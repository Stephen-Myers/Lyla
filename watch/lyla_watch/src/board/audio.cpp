#include "audio.h"

#include <Arduino.h>
#include <ESP_I2S.h>
#include <Wire.h>
#include <esp_heap_caps.h>

#include <algorithm>
#include <atomic>
#include <mutex>

#include "../core/audio_math.h"
#include "../vendor/es8311/es8311.h"
#include "microphone.h"
#include "pins.h"

static constexpr size_t kBlock = AUDIO_RATE / 50;  // 20 ms
static constexpr int kStaleBlocks = 8;             // sound buffered before recording began, and the microphone settling
static constexpr int kDrainBlocks = 6;             // silence that pushes the last words out

static I2SClass i2s;
static std::atomic<bool> taskBusy{false};  // the audio task may be using I2S

static std::atomic<float> level{0};

// Main loop only.
static bool taskRunning = false, i2sRunning = false;
static bool speakerOk = false, microphoneOk = false, microphoneOn = false;

// Shared with the audio task; hold `lock` to touch any of it.
static std::mutex lock;
static AudioState state = AudioState::Idle;
static int16_t* recording = nullptr;
static size_t recordingCapacity = 0, recordingLimit = 0, recordingCount = 0;
static int skipBlocks = 0;
static const int16_t* playing = nullptr;
static size_t playingCount = 0, playingAt = 0;
static int drainBlocks = 0;

static void recordBlock() {
  static int16_t stereo[kBlock * 2], mono[kBlock];
  const size_t bytes = i2s.readBytes(reinterpret_cast<char*>(stereo), sizeof stereo);
  if (!bytes) {
    vTaskDelay(pdMS_TO_TICKS(5));
    return;
  }
  const size_t frames = bytes / 4;
  stereoToMono(stereo, frames, mono);
  static LowCut lowCut;  // the skipped blocks below give it time to settle
  lowCut.run(mono, frames);

  std::lock_guard<std::mutex> hold(lock);
  if (state != AudioState::Recording) return;
  if (skipBlocks > 0) {
    skipBlocks--;
    return;
  }
  const size_t take = std::min(frames, recordingLimit - recordingCount);
  std::copy_n(mono, take, recording + recordingCount);
  recordingCount += take;
  if (recordingCount >= recordingLimit) state = AudioState::Idle;
}

static void playBlock() {
  static int16_t mono[kBlock], stereo[kBlock * 2];
  {
    std::lock_guard<std::mutex> hold(lock);
    if (state != AudioState::Playing) return;
    const size_t take = std::min(kBlock, playingCount - playingAt);
    std::copy_n(playing + playingAt, take, mono);
    std::fill(mono + take, mono + kBlock, 0);
    playingAt += take;
    if (take == 0 && drainBlocks-- <= 0) {
      state = AudioState::Idle;
      digitalWrite(PIN_AMP, LOW);
      return;
    }
  }
  level = loudness(mono, kBlock);
  monoToStereo(mono, kBlock, stereo);
  i2s.write(reinterpret_cast<uint8_t*>(stereo), sizeof stereo);
}

static void audioTask(void*) {
  for (;;) {
    taskBusy = true;  // before reading the state, so stopHardware can trust it
    const AudioState now = audioState();
    if (now == AudioState::Recording) recordBlock();
    if (now == AudioState::Playing) playBlock();
    taskBusy = false;
    if (now == AudioState::Idle) vTaskDelay(pdMS_TO_TICKS(10));
  }
}

static bool codecBegin() {
  static es8311_handle_t codec = es8311_create(0, ES8311_ADDRESS_0);
  if (!codec) return false;
  es8311_clock_config_t clock = {};
  clock.mclk_from_mclk_pin = true;
  clock.mclk_frequency = AUDIO_RATE * 256;
  clock.sample_frequency = AUDIO_RATE;
  return es8311_init(codec, &clock, ES8311_RESOLUTION_16, ES8311_RESOLUTION_16) == ESP_OK &&
         es8311_sample_frequency_config(codec, clock.mclk_frequency, clock.sample_frequency) == ESP_OK &&
         es8311_microphone_config(codec, false) == ESP_OK && es8311_voice_volume_set(codec, 85, nullptr) == ESP_OK &&
         es8311_microphone_gain_set(codec, ES8311_MIC_GAIN_18DB) == ESP_OK;
}

/// Without its clock the speaker chip is silent but still draws power, so tell it to shut down.
/// The values are Espressif's es8311_suspend (esp-adf); codecBegin resets the chip and undoes them.
static bool codecSleep() {
  static constexpr uint8_t kAnalogPower = 0x0D, kAllOff = 0xFA;
  static constexpr uint8_t kOff[][2] = {{0x32, 0x00}, {0x17, 0x00}, {0x0E, 0xFF}, {0x12, 0x02},
                                        {0x14, 0x00}, {kAnalogPower, kAllOff}, {0x15, 0x00}, {0x45, 0x01}};
  for (const auto& setting : kOff) {
    Wire.beginTransmission(ES8311_ADDRESS_0);
    Wire.write(setting, 2);
    if (Wire.endTransmission() != 0) return false;
  }
  Wire.beginTransmission(ES8311_ADDRESS_0);
  Wire.write(kAnalogPower);
  return Wire.endTransmission() == 0 && Wire.requestFrom(ES8311_ADDRESS_0, 1) == 1 && Wire.read() == kAllOff;
}

/// Starts whatever isn't running. The chips need the clock that I2S provides, so I2S goes first.
static void startHardware() {
  if (!i2sRunning) {
    i2s.setPins(PIN_I2S_BCLK, PIN_I2S_LRCK, PIN_I2S_OUT, PIN_I2S_IN, PIN_I2S_MCLK);
    i2sRunning = i2s.begin(I2S_MODE_STD, AUDIO_RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, I2S_STD_SLOT_BOTH);
  }
  if (i2sRunning && !speakerOk) speakerOk = codecBegin();
}

/// The microphone runs only while recording.
static bool microphoneOnNow() {
  startHardware();
  microphoneOk = microphoneOn = i2sRunning && microphoneBegin();
  return microphoneOn;
}

static void microphoneOffNow() {
  microphoneSleep();
  microphoneOn = false;
}

void audioBegin() {
  pinMode(PIN_AMP, OUTPUT);
  digitalWrite(PIN_AMP, LOW);
  startHardware();
  microphoneOnNow();  // to find out whether it works
  microphoneOffNow();
  taskRunning = xTaskCreatePinnedToCore(audioTask, "audio", 4096, nullptr, 5, nullptr, 0) == pdPASS;
}

bool speakerReady() { return taskRunning && speakerOk; }

bool microphoneReady() { return taskRunning && microphoneOk; }

void audioPoll() {
  if (microphoneOn && audioState() != AudioState::Recording) microphoneOffNow();
}

AudioState audioState() {
  std::lock_guard<std::mutex> hold(lock);
  return state;
}

bool recordStart(size_t maxSamples) {
  if (!taskRunning || !maxSamples || audioState() != AudioState::Idle || !microphoneOnNow()) return false;
  std::lock_guard<std::mutex> hold(lock);
  if (maxSamples > recordingCapacity) {
    heap_caps_free(recording);
    recording = static_cast<int16_t*>(heap_caps_malloc(maxSamples * sizeof(int16_t), MALLOC_CAP_SPIRAM));
    recordingCapacity = recording ? maxSamples : 0;
  }
  recordingCount = 0;
  if (!recording) return false;
  recordingLimit = maxSamples;
  skipBlocks = kStaleBlocks;
  state = AudioState::Recording;
  return true;
}

void recordStop() {
  std::lock_guard<std::mutex> hold(lock);
  if (state == AudioState::Recording) state = AudioState::Idle;
}

const int16_t* recorded(size_t& count) {
  std::lock_guard<std::mutex> hold(lock);
  count = recordingCount;
  return recording;
}

bool playStart(const int16_t* mono, size_t count) {
  if (!taskRunning || !mono || !count || audioState() != AudioState::Idle) return false;
  startHardware();  // tries again if the speaker failed earlier
  if (!speakerOk) return false;
  std::lock_guard<std::mutex> hold(lock);
  playing = mono;
  playingCount = count;
  playingAt = 0;
  level = loudness(mono, std::min(count, kBlock));
  drainBlocks = kDrainBlocks;
  digitalWrite(PIN_AMP, HIGH);
  state = AudioState::Playing;
  return true;
}

float audioLevel() { return audioState() == AudioState::Playing ? level.load() : 0; }

void audioStop() {
  std::lock_guard<std::mutex> hold(lock);
  digitalWrite(PIN_AMP, LOW);
  state = AudioState::Idle;
}

bool audioSetAwake(bool awake) {
  if (awake) {
    startHardware();
    return speakerOk;
  }
  if (audioState() != AudioState::Idle) return false;
  if (microphoneOn) microphoneOffNow();
  while (taskBusy) delay(1);  // it may still be finishing its last block
  const bool off = codecSleep();
  if (i2sRunning) i2s.end();
  i2sRunning = speakerOk = false;
  return off;
}

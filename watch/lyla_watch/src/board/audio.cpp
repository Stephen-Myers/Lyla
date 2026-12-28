#include "audio.h"

#include <Arduino.h>
#include <ESP_I2S.h>
#include <esp_heap_caps.h>

#include <algorithm>
#include <mutex>

#include "../core/audio_math.h"
#include "../vendor/es8311/es8311.h"
#include "microphone.h"
#include "pins.h"

static constexpr size_t kBlock = AUDIO_RATE / 50;  // 20 ms
static constexpr int kStaleBlocks = 5;             // sound the driver buffered before recording began
static constexpr int kDrainBlocks = 6;             // silence that pushes the last words out

static I2SClass i2s;
static bool ready = false;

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
  monoToStereo(mono, kBlock, stereo);
  i2s.write(reinterpret_cast<uint8_t*>(stereo), sizeof stereo);
}

static void audioTask(void*) {
  for (;;) {
    switch (audioState()) {
      case AudioState::Recording: recordBlock(); break;
      case AudioState::Playing: playBlock(); break;
      case AudioState::Idle: vTaskDelay(pdMS_TO_TICKS(10)); break;
    }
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

/// The sound chips need the clock that I2S provides, so I2S goes first.
static bool hardwareBegin() {
  i2s.setPins(PIN_I2S_BCLK, PIN_I2S_LRCK, PIN_I2S_OUT, PIN_I2S_IN, PIN_I2S_MCLK);
  if (!i2s.begin(I2S_MODE_STD, AUDIO_RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, I2S_STD_SLOT_BOTH)) {
    return false;
  }
  return codecBegin() && microphoneBegin();
}

bool audioBegin() {
  pinMode(PIN_AMP, OUTPUT);
  digitalWrite(PIN_AMP, LOW);
  if (!hardwareBegin()) return false;
  ready = xTaskCreatePinnedToCore(audioTask, "audio", 4096, nullptr, 5, nullptr, 0) == pdPASS;
  return ready;
}

AudioState audioState() {
  std::lock_guard<std::mutex> hold(lock);
  return state;
}

bool recordStart(size_t maxSamples) {
  std::lock_guard<std::mutex> hold(lock);
  if (!ready || state != AudioState::Idle || !maxSamples) return false;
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
  std::lock_guard<std::mutex> hold(lock);
  if (!ready || state != AudioState::Idle || !mono || !count) return false;
  playing = mono;
  playingCount = count;
  playingAt = 0;
  drainBlocks = kDrainBlocks;
  digitalWrite(PIN_AMP, HIGH);
  state = AudioState::Playing;
  return true;
}

void audioStop() {
  std::lock_guard<std::mutex> hold(lock);
  digitalWrite(PIN_AMP, LOW);
  state = AudioState::Idle;
}

void audioSetAwake(bool awake) {
  // Only stopped while Idle, when the audio task leaves I2S alone.
  static bool stopped = false;
  std::lock_guard<std::mutex> hold(lock);
  if (!awake) {
    if (!ready || state != AudioState::Idle) return;
    microphoneSleep();
    i2s.end();
    ready = false;
    stopped = true;
  } else if (stopped) {
    ready = hardwareBegin();
    stopped = false;
  }
}

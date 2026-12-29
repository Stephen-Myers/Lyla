// Lyla on the Waveshare ESP32-S3-Touch-AMOLED-2.06.
#include <Wire.h>
#include <lvgl.h>

#include <atomic>

#include "src/board/audio.h"
#include "src/board/battery.h"
#include "src/board/display.h"
#include "src/board/flash_check.h"
#include "src/board/pins.h"
#include "src/board/rtc.h"
#include "src/board/sleep.h"
#include "src/board/touch.h"
#include "src/core/alarm_bell.h"
#include "src/core/audio_math.h"
#include "src/core/button.h"
#include "src/core/clock_text.h"
#include "src/core/command.h"
#include "src/core/mouth.h"
#include "src/core/power_state.h"
#include "src/core/touch_gate.h"
#include "src/ui/head_view.h"
#include "src/ui/home_screen.h"

static PowerState power(0);
static std::atomic<bool> buttonReleased{false}, buttonDown{false};  // kept by buttonTask
static CommandReader commands;
static AlarmBell bell;
static TouchGate touchGate;
static Mouth mouth;
static BatteryInfo battery = {false, false, true, -1};
static std::string parts;  // the chips that started, for "status"
static bool displayReady = false;
static bool screenOn = true;
static bool touched = false;
static AudioState lastAudio = AudioState::Idle;
static bool echoing = false;        // the orb's recording plays back when it ends
static bool recordReport = false;   // "record" command: report when it ends
static uint32_t touchReportUntil = 0;  // "touch" command: report the next tap until then

static void startPart(const char* name, bool ok) {
  if (ok) {
    parts += (parts.empty() ? "" : ",") + std::string(name);
  } else {
    Serial.printf("err %s did not start\n", name);
  }
}

/// Watches the power button apart from the main loop, which can be busy drawing for longer than a
/// quick press lasts.
static void buttonTask(void*) {
  Button button;
  for (;;) {
    if (button.update(digitalRead(PIN_POWER_BUTTON) == HIGH, millis())) buttonReleased = true;
    buttonDown = button.down();
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

static void readTouch(lv_indev_t*, lv_indev_data_t* data) {
  static bool down = false;
  int x, y;
  const bool finger = touchGate.pass(touchRead(x, y));
  data->state = finger ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
  if (finger) {
    data->point.x = x;
    data->point.y = y;
    touched = true;
    if (!down && touchReportUntil) {
      Serial.printf("ok touch %d %d\n", x, y);
      touchReportUntil = 0;
    }
  }
  down = finger;
}

/// One second of 440 Hz.
static bool playTone() {
  constexpr size_t kCount = AUDIO_RATE;
  static int16_t* tone = nullptr;
  if (!tone) {
    tone = static_cast<int16_t*>(ps_malloc(kCount * sizeof(int16_t)));
    if (!tone) return false;
    sine(tone, kCount, 440, 0.5f, AUDIO_RATE);
  }
  return playStart(tone, kCount);
}

/// Tap to record, tap to hear it, tap to stop.
static void orbTapped() {
  switch (audioState()) {
    case AudioState::Idle:
      echoing = recordStart(AUDIO_RATE * 5);
      if (!echoing) homeSetOrb(OrbMood::Idle, "Microphone isn't working");
      break;
    case AudioState::Recording: recordStop(); break;
    case AudioState::Playing: audioStop(); break;
  }
}

static void stopSound() {
  echoing = recordReport = false;
  audioStop();
}

static void setScreen(bool on) {
  screenOn = on;
  if (!displayReady) return;
  if (!on) {
    // Forget a finger that is still down, or it would count as a tap when the screen returns.
    lv_indev_reset(nullptr, nullptr);
    touchGate.close();
    headViewPause(true);
  }
  displaySetOn(on);
  if (on) headViewPause(false);
}

/// Follows the audio task: plays an echo when its recording ends and keeps the orb in step.
static void followAudio() {
  const AudioState state = audioState();
  if (state == lastAudio) return;
  const bool recordingEnded = lastAudio == AudioState::Recording;
  lastAudio = state;
  if (recordingEnded) {
    size_t count;
    const int16_t* sound = recorded(count);
    if (recordReport) Serial.printf("ok record samples=%u loudness=%.4f\n", count, loudness(sound, count));
    recordReport = false;
    if (echoing && playStart(sound, count)) lastAudio = AudioState::Playing;
    echoing = false;
  }
  if (!displayReady) return;
  switch (lastAudio) {
    case AudioState::Idle: homeSetOrb(OrbMood::Idle, "Tap and talk"); break;
    case AudioState::Recording: homeSetOrb(OrbMood::Listening, "Listening"); break;
    case AudioState::Playing: homeSetOrb(OrbMood::Speaking, "Speaking"); break;
  }
}

/// Her mouth moves with the sound, and is shut without it.
static void followMouth() {
  if (audioState() == AudioState::Playing) {
    headViewMouth(mouth.shape(audioLevel(), millis()));
  } else {
    mouth.reset();
    headViewMouth(0);
  }
}

static void refreshHome() {
  WallTime now{};
  const bool valid = rtcRead(now);
  battery = batteryRead();
  if (displayReady) {
    homeUpdate(timeText(now, valid), dateText(now, valid),
               batteryText(battery.present, battery.percent, battery.charging));
  }
}

/// Sets the clock's alarm `arg` seconds ahead, 10 to 3600.
static bool wakeIn(const std::string& arg) {
  if (arg.empty() || arg.size() > 4 || arg.find_first_not_of("0123456789") != std::string::npos) return false;
  const int seconds = std::stoi(arg);
  WallTime now;
  return seconds >= 10 && seconds <= 3600 && rtcRead(now) && rtcWakeAt(addSeconds(now, seconds));
}

/// Where `name` is in the list, or -1.
static int nameIndex(const std::string& name, std::initializer_list<const char*> names) {
  int index = 0;
  for (const char* one : names) {
    if (name == one) return index;
    index++;
  }
  return -1;
}

static void runCommand(const Command& c) {
  if (c.name == "ping") {
    Serial.println("ok pong");
  } else if (c.name == "info") {
    Serial.printf("ok info psram=%u flash=%u\n", ESP.getPsramSize(), ESP.getFlashChipSize());
  } else if (c.name == "flashcheck") {
    Serial.println(flashHighCheck() ? "ok flashcheck" : "err flashcheck");
  } else if (c.name == "time") {
    WallTime t;
    const bool ok = parseWallTime(c.arg, t) && rtcSet(t);
    Serial.println(ok ? "ok time" : "err time");
    refreshHome();
  } else if (c.name == "status") {
    WallTime now{};
    const bool valid = rtcRead(now);
    const SleepStats slept = sleepStats();
    Serial.printf("ok status time=%s:%02d date=%s battery=%s usb=%d screen=%d sleeps=%lu slept=%lus parts=%s\n",
                  timeText(now, valid).c_str(), now.second, dateText(now, valid).c_str(),
                  batteryText(battery.present, battery.percent, battery.charging).c_str(), battery.usbPower, screenOn, slept.times, slept.seconds,
                  parts.c_str());
  } else if (c.name == "drain") {
    const SleepStats s = sleepStats();
    Serial.printf("ok drain longest=%lus battery=%d%%>%d%% voltage=%d>%dmV every10min=", s.longestSeconds,
                  s.percentBefore, s.percentAfter, s.millivoltsBefore, s.millivoltsAfter);
    for (int millivolts : s.every10Min) Serial.printf("%d,", millivolts);
    Serial.printf(" now=%dmV speaker=%s\n", batteryRead().millivolts, s.speakerOff ? "off" : "on");
  } else if (c.name == "head") {
    const HeadStats s = headViewStats();
    if (s.bodies) {
      Serial.printf("ok head bodies=%d fps=%.1f slowest=%dms mouth=%d\n", s.bodies, s.fps, s.slowestMs, s.mouth);
    } else {
      Serial.println("ok head none");
    }
  } else if (c.name == "pose") {
    const int pose = nameIndex(c.arg, {"idle", "listening", "thinking"});
    if (pose >= 0) headViewPose(static_cast<HeadPose>(pose));
    Serial.println(pose >= 0 ? "ok pose" : "err pose");
  } else if (c.name == "mood") {
    const int mood = nameIndex(c.arg, {"neutral", "happy", "sad", "angry", "surprised", "relaxed"});
    if (mood >= 0) headViewMood(static_cast<HeadMood>(mood));
    Serial.println(mood >= 0 ? "ok mood" : "err mood");
  } else if (c.name == "sleep-usb") {
    stopSound();
    Serial.println("ok sleep-usb");
    Serial.flush();
    delay(100);
    setScreen(false);
    sleepAsIfJustPluggedIn();
    power.wokeUp(millis(), false);
    setScreen(true);
  } else if (c.name == "i2c") {
    Serial.print("ok i2c");
    for (int address = 8; address < 120; address++) {
      Wire.beginTransmission(address);
      if (Wire.endTransmission() == 0) Serial.printf(" %02x", address);
    }
    Serial.println();
  } else if (c.name == "tone") {
    Serial.println(playTone() ? "ok tone" : "err tone");
  } else if (c.name == "record") {
    recordReport = recordStart(AUDIO_RATE * 3);
    if (!recordReport) Serial.println("err record");
  } else if (c.name == "wake-in") {
    Serial.println(wakeIn(c.arg) ? "ok wake-in" : "err wake-in");
  } else if (c.name == "touch") {
    touchReportUntil = millis() + 10000;
    if (!touchReportUntil) touchReportUntil = 1;
  } else {
    Serial.println("err unknown command");
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // never wait for a PC that isn't listening
  pinMode(PIN_POWER_BUTTON, INPUT);
  pinMode(PIN_RTC_INT, INPUT_PULLUP);
  xTaskCreatePinnedToCore(buttonTask, "button", 2048, nullptr, 4, nullptr, 0);
  Wire.begin(PIN_SDA, PIN_SCL);

  displayReady = displayBegin();
  startPart("display", displayReady);
  startPart("touch", touchBegin());
  startPart("clock", rtcBegin());
  startPart("battery", batteryBegin());
  audioBegin();
  startPart("speaker", speakerReady());
  startPart("microphone", microphoneReady());

  if (displayReady) {
    lv_indev_t* input = lv_indev_create();
    lv_indev_set_type(input, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(input, readTouch);
    homeBegin(orbTapped);
    homeSetOrb(OrbMood::Idle, "Tap and talk");
  }
  refreshHome();
  power = PowerState(millis());
}

void loop() {
  Command c;
  while (Serial.available()) {
    if (commands.feed(static_cast<char>(Serial.read()), c)) runCommand(c);
  }

  const uint32_t now = millis();
  static uint32_t refreshedMs = 0;
  if (now - refreshedMs >= 1000) {
    refreshedMs = now;
    refreshHome();
  }
  if (touchReportUntil && static_cast<int32_t>(now - touchReportUntil) >= 0) {
    touchReportUntil = 0;
    Serial.println("err touch");
  }

  if (rtcWakeActive()) {
    rtcClearWake();
    power.wokeUp(now, false);
    bell.fired(now);
    Serial.println("ok alarm");
  }
  switch (bell.next(audioState() == AudioState::Idle, now)) {
    case AlarmBell::Action::StopSound: stopSound(); break;
    case AlarmBell::Action::Ring:
      if (playTone()) bell.rang();
      break;
    case AlarmBell::Action::None: break;
  }
  followAudio();
  audioPoll();
  const bool busy = audioState() != AudioState::Idle;
  const bool released = buttonReleased.exchange(false);
  const PowerDecision decision = power.update({now, touched, released, busy, battery.usbPower});
  touched = false;
  if (decision.screenOn != screenOn) {
    // Only the button turns the screen off mid-sound, and it means stop: no listening in the dark.
    if (!decision.screenOn) stopSound();
    setScreen(decision.screenOn);
  }
  if (displayReady && screenOn) {
    followMouth();
    headViewRun();
    lv_timer_handler();
  }
  if (decision.sleepNow) {
    // The loop above handles the alarm itself once awake.
    const WakeCause cause = sleepNow();
    if (cause != WakeCause::Clock) {
      setScreen(true);
      // Waking takes a third of a second. The press that did it may be over; if not, ignore its release.
      const bool held = digitalRead(PIN_POWER_BUTTON) == HIGH || buttonDown;
      buttonReleased = false;
      power.wokeUp(millis(), held);
    }
  }
  delay(5);
}

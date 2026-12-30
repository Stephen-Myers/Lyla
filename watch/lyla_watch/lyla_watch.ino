// Lyla on the Waveshare ESP32-S3-Touch-AMOLED-2.06.
#include <Wire.h>
#include <lvgl.h>

#include <atomic>

#include "src/board/audio.h"
#include "src/board/battery.h"
#include "src/board/display.h"
#include "src/board/flash_check.h"
#include "src/board/pc_link.h"
#include "src/board/pins.h"
#include "src/board/rtc.h"
#include "src/board/settings_store.h"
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
#include "src/core/turn.h"
#include "src/ui/confirm_view.h"
#include "src/ui/head_view.h"
#include "src/ui/home_screen.h"
#include "src/ui/quick_panel.h"

static PowerState power(0);
static std::atomic<bool> buttonReleased{false}, buttonDown{false};  // kept by buttonTask
static std::atomic<uint32_t> presses{0};                            // for "status", as is `touches`
static uint32_t touches = 0;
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
static Settings settings;
static PcLink pc;
static Turn turn;
static bool orbTouched = false;     // for the turn to see
static TurnInput::Answer answered = TurnInput::Answer::None;
static bool voicePlaying = false;   // the speaker belongs to the turn
static bool pretend = false;        // "ask-test": send what the microphone hears, speech or not
static bool echoing = false;        // the orb's recording plays back when it ends
static bool recordReport = false;   // "record" command: report when it ends
static constexpr size_t kLongestQuestion = AUDIO_RATE * 60;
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
    if (button.update(digitalRead(PIN_POWER_BUTTON) == HIGH, millis())) {
      buttonReleased = true;
      presses++;
    }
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
    if (!down) touches++;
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

/// Two seconds of tone, arriving in pieces as her voice will, with one long gap in the middle.
static void streamTest(void*) {
  constexpr size_t kPiece = AUDIO_RATE / 10;
  static int16_t tone[kPiece];  // 44 whole waves, so the pieces join up
  sine(tone, kPiece, 440, 0.5f, AUDIO_RATE);
  uint32_t wrote = 0;
  for (int i = 0; i < 20; i++) {
    wrote += streamWrite(tone, kPiece);
    vTaskDelay(pdMS_TO_TICKS(i == 9 ? 1000 : 100));
  }
  streamGo();
  while (audioState() == AudioState::Playing && streamPlayed() < wrote) vTaskDelay(pdMS_TO_TICKS(10));
  audioStop();
  Serial.printf("ok stream-test wrote=%lu played=%lu\n", wrote, streamPlayed());
  vTaskDelete(nullptr);
}

/// Talks to the PC once there is one. Until then: tap to record, tap to hear it, tap to stop.
static void orbTapped() {
  if (pc.paired()) {
    const bool talking = turn.view().phase != TurnView::Phase::Idle;
    if (audioState() == AudioState::Playing ? !voicePlaying : !talking && audioState() != AudioState::Idle) audioStop();  // an alarm
    else orbTouched = true;
    return;
  }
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
  echoing = recordReport = voicePlaying = false;
  audioStop();
}

/// Moves the conversation along: gives the turn what happened, and does what it decides.
static void runTurn(bool screenOff, bool alarm) {
  if (!pc.paired()) return;
  BrainEvent event;
  TurnInput in;
  in.now = millis();
  in.tapped = orbTouched;
  in.screenOff = screenOff;
  static bool wasOn = true;  // starting up is not waking
  in.screenOn = screenOn && !wasOn;
  wasOn = screenOn;
  in.alarm = alarm;
  in.recording = audioState() == AudioState::Recording;
  in.heard = recordHeard();
  in.wifi = pc.wifi();
  in.brain = pc.state();
  in.played = pc.played();
  if (pc.next(event)) in.event = &event;
  in.answer = answered;
  orbTouched = false;
  answered = TurnInput::Answer::None;

  static uint32_t recordingSince = 0;
  if (pretend) in.heard = in.now - recordingSince > 900 ? SpeechEnd::Heard::Finished : SpeechEnd::Heard::Waiting;

  const TurnActions act = turn.update(in);
  if (act.stopRecording) recordStop();
  if (act.voiceOff) {
    pc.voice(PcLink::Voice::Drop);
    if (voicePlaying) audioStop();
    voicePlaying = false;
  }
  if (act.cancel) {
    pc.cancel();
    pretend = false;
  }
  if (act.record) {
    pc.listen();
    recordingSince = in.now;
    if (!recordStart(kLongestQuestion)) {
      pc.cancel();
      turn.cannotRecord(in.now);
    }
  }
  if (act.ask) {
    size_t count;
    const int16_t* sound = recorded(count);
    pretend = false;
    pc.ask(turn.number(), sound, count, !settings.muted);
  }
  if (act.voiceOn) {
    // She may have been muted after the question was sent.
    voicePlaying = !settings.muted && streamStart();
    if (!voicePlaying) turn.cannotSpeak();
    pc.voice(voicePlaying ? PcLink::Voice::Play : PcLink::Voice::Drop);
  }
  if (!act.answered.empty()) pc.answer(act.answered, act.accepted);
}

/// Shows where the conversation is.
static void showTurn() {
  if (!displayReady || !pc.paired()) return;
  using Phase = TurnView::Phase;
  const TurnView& view = turn.view();
  confirmShow(view.confirmId, view.confirmText, view.confirmWhole);
  static Phase shown = Phase::Idle;
  static std::string words = "-";
  static HeadMood mood = HeadMood::Neutral;
  if (view.mood != mood) headViewMood(mood = view.mood);
  if (view.phase == shown && view.words == words) return;
  shown = view.phase;
  words = view.words;
  switch (view.phase) {
    case Phase::Idle: homeSetOrb(OrbMood::Idle, words); break;
    case Phase::Recording: homeSetOrb(OrbMood::Listening, "Listening"); break;
    case Phase::Replying: homeSetOrb(OrbMood::Speaking, words); break;
    default: homeSetOrb(OrbMood::Thinking, words); break;
  }
}

static void setScreen(bool on) {
  screenOn = on;
  if (!displayReady) return;
  if (!on) {
    // Forget a finger that is still down, or it would count as a tap when the screen returns.
    lv_indev_reset(nullptr, nullptr);
    touchGate.close();
    quickClose();
  }
  displaySetOn(on);
  if (!on) {
    headViewSettle();
    headViewPause(true);
  }
  if (on) headViewPause(false);
}

static void quickChanged(QuickSettings now) {
  settings.volume = now.volume;
  settings.muted = now.muted;
  audioVolume(settings.volume);
  if (settings.muted && voicePlaying) {
    // She goes on in writing.
    pc.voice(PcLink::Voice::Drop);
    stopSound();
    turn.cannotSpeak();
  }
}

/// The connection, in words.
static std::string linkText() {
  if (!pc.paired()) return "Not set up yet. On your PC, open Lyla's settings and choose Watch";
  if (!pc.wifi()) return "Looking for your Wi-Fi";
  if (pc.state() != BrainState::Ready) return "Wi-Fi is on. Looking for Lyla on your PC";
  const std::string missing = pc.status().missing;
  if (missing.find("stt") != std::string::npos) return "Connected, but Lyla can't hear yet: set up Speech to text on your PC";
  if (missing == "voice") return "Connected. For her voice, set up ElevenLabs on your PC";
  return "Connected to Lyla on your PC";
}

/// Follows the audio task: plays an echo when its recording ends and keeps the orb in step.
static void followAudio() {
  if (echoing && audioState() == AudioState::Recording) {
    const SpeechEnd::Heard heard = recordHeard();
    if (heard == SpeechEnd::Heard::Finished || heard == SpeechEnd::Heard::Nothing) recordStop();
    if (heard == SpeechEnd::Heard::Nothing) echoing = false;
  }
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
  if (!displayReady || pc.paired()) return;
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
    const char* link = !pc.paired() ? "" : pc.state() == BrainState::Ready ? "PC  " : "OFF  ";
    homeUpdate(timeText(now, valid), dateText(now, valid),
               link + batteryText(battery.present, battery.percent, battery.charging));
    if (quickIsOpen()) quickLink(linkText());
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

static void pulledDown() {
  quickLink(linkText());
  quickOpen({settings.volume, settings.muted});
}

static void useSettings() {
  settings = settingsLoad();
  audioVolume(settings.volume);
  pc.use(settings.wifi, settings.pc);
  if (displayReady) homeSetOrb(OrbMood::Idle, pc.paired() ? "" : "Tap and talk");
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
    Serial.printf("ok status time=%02d:%02d:%02d date=%s battery=%s usb=%d screen=%d sleeps=%lu slept=%lus touches=%lu presses=%lu parts=%s\n",
                  now.hour, now.minute, now.second, dateText(now, valid).c_str(),
                  batteryText(battery.present, battery.percent, battery.charging).c_str(), battery.usbPower, screenOn, slept.times, slept.seconds,
                  touches, presses.load(),
                  parts.c_str());
  } else if (c.name == "drain" && c.arg == "clear") {
    sleepStatsClear();
    Serial.println("ok drain clear");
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
    pc.want(false);
    while (!pc.resting()) delay(5);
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
  } else if (c.name == "volume") {
    const bool ok = !c.arg.empty() && c.arg.size() <= 3 && c.arg.find_first_not_of("0123456789") == std::string::npos;
    if (ok) audioVolume(std::stoi(c.arg));
    Serial.println(ok ? "ok volume" : "err volume");
  } else if (c.name == "mute") {
    quickChanged({settings.volume, c.arg == "1"});
    Serial.println("ok mute");
  } else if (c.name == "stream-test") {
    if (!streamStart()) {
      Serial.println("err stream-test");
    } else if (xTaskCreatePinnedToCore(streamTest, "stream", 4096, nullptr, 3, nullptr, 0) != pdPASS) {
      audioStop();
      Serial.println("err stream-test");
    }
  } else if (c.name == "record") {
    recordReport = recordStart(AUDIO_RATE * 3);
    if (!recordReport) Serial.println("err record");
  } else if (c.name == "wifi") {
    WifiLogin wifi;
    const bool ok = parseWifi(c.arg, wifi) && settingsSaveWifi(wifi);
    if (ok) useSettings();
    Serial.println(ok ? "ok wifi" : "err wifi");
  } else if (c.name == "pair") {
    PcPairing to;
    const bool ok = parsePairing(c.arg, to) && settingsSavePairing(to);
    if (ok) useSettings();
    Serial.println(ok ? "ok pair" : "err pair");
  } else if (c.name == "unpair") {
    const bool ok = settingsForget();
    useSettings();
    Serial.println(ok ? "ok unpair" : "err unpair");
  } else if (c.name == "misremember") {
    const int what = nameIndex(c.arg, {"router", "address"});
    if (what >= 0) pc.misremember(what ? PcLink::Memory::Address : PcLink::Memory::Router);
    Serial.println(what >= 0 ? "ok misremember" : "err misremember");
  } else if (c.name == "link") {
    static constexpr const char* kStates[] = {"off", "connecting", "ready"};
    const PcLink::Status s = pc.status();
    Serial.printf("ok link paired=%d wifi=%s pc=%s address=%s refusal=%d took=%lu,%lu,%lu missing=%s heap=%u lowest=%u stack=%u\n", pc.paired(),
                  pc.wifi() ? "on" : "off", kStates[static_cast<int>(pc.state())], s.address.c_str(), s.refusal,
                  s.join, s.addressed, s.pc, s.missing.c_str(), s.heap, s.lowest, s.stack);
  } else if (c.name == "say") {
    homeSetOrb(OrbMood::Speaking, c.arg);
    Serial.println("ok say");
  } else if (c.name == "panel") {
    pulledDown();
    Serial.println("ok panel");
  } else if (c.name == "ask-test") {
    pretend = orbTouched = true;
    Serial.println("ok ask-test");
  } else if (c.name == "tap") {
    orbTapped();
    Serial.println("ok tap");
  } else if (c.name == "screen-off") {
    buttonReleased = true;
    Serial.println("ok screen-off");
  } else if (c.name == "turn") {
    const TurnView& view = turn.view();
    Serial.printf("ok turn number=%lu phase=%d played=%lu busy=%d mood=%d confirm=%s offered=%d words=%s\n", turn.number(),
                  static_cast<int>(view.phase), pc.played(), view.busy, static_cast<int>(view.mood), view.confirmId.c_str(), confirmOffered(),
                  view.words.c_str());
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
    homeBegin(orbTapped, pulledDown);
    quickBegin(quickChanged, [] { settingsSaveSound(settings.volume, settings.muted); });
    confirmBegin([](bool yes) { answered = yes ? TurnInput::Answer::Confirmed : TurnInput::Answer::Declined; });
  }
  useSettings();  // it writes on the screen
  pc.begin();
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

  const bool alarm = rtcWakeActive();
  if (alarm) {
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
  const bool busy = audioState() != AudioState::Idle || turn.view().busy;
  const bool released = buttonReleased.exchange(false);
  const PowerDecision decision = power.update({now, touched, released, busy, battery.usbPower});
  touched = false;
  runTurn(screenOn && !decision.screenOn, alarm);
  if (decision.screenOn != screenOn) {
    // Only the button turns the screen off mid-sound, and it means stop: no listening in the dark.
    if (!decision.screenOn) stopSound();
    setScreen(decision.screenOn);
  }
  pc.want(screenOn || turn.view().busy);
  if (displayReady && screenOn) {
    showTurn();
    followMouth();
    headViewRun();
    lv_timer_handler();
  }
  if (decision.sleepNow && pc.resting()) {
    // The loop above handles the alarm itself once awake.
    const WakeCause cause = sleepNow();
    buttonReleased = false;  // a press just before sleeping would turn the screen off again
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

#include "turn.h"

#include <algorithm>

#include "screen_text.h"

static constexpr uint32_t kMistakeMs = 1000;    // two taps this close, and nothing said, were an accident
static constexpr uint32_t kConnectMs = 1500;    // for the PC to answer once there is Wi-Fi
static constexpr uint32_t kChooseMs = 8000;     // for all of it
static constexpr uint32_t kThinkingMs = 1000;   // a shorter silence is only a gap between sentences
static constexpr uint32_t kSaidMs = 4000;       // how long her last words stay
static constexpr uint32_t kApartMs = 6000;     // connecting after waking takes about 3.5 s; longer is a failure
static constexpr uint32_t kGladMs = 4000;      // to be awake again
static constexpr uint32_t kReadMs = 3000, kReadLetterMs = 60;

TurnActions Turn::update(const TurnInput& in) {
  TurnActions out;
  const uint32_t now = in.now;
  Phase& phase = view_.phase;

  const bool apart = in.brain == BrainState::Connecting;  // Off: nobody is trying
  if (apart && !apart_) apartAt_ = now;
  apart_ = apart;
  if (in.screenOn) {
    woke_ = true;
    wokeAt_ = now;
  }
  if (in.screenOff || now - wokeAt_ >= kGladMs) woke_ = false;

  if (in.screenOff || (in.alarm && phase == Phase::Recording)) {
    out.stopRecording = phase == Phase::Recording;
    out.voiceOff = sent();  // the PC finishes what it was asked
    out.cancel = phase == Phase::Recording || phase == Phase::Choosing || phase == Phase::Sending;
    view_.words.clear();
    finish(now);
  } else if (in.alarm && phase != Phase::Idle) {
    silent_ = out.voiceOff = true;
  }

  if (in.event) {
    // What is due now comes first: the event may end the turn.
    if (sent()) show(now, in.played);
    receive(*in.event, now, out);
  }

  if (!confirms_.empty()) {
    const Confirming& asked = confirms_.front();
    const bool confirmed = in.answer == TurnInput::Answer::Confirmed;
    if (in.answer == TurnInput::Answer::Declined || (confirmed && asked.whole)) {
      out.answered = asked.id;
      out.accepted = confirmed;
      confirms_.erase(confirms_.begin());
    }
  } else if (in.tapped) {
    if (phase != Phase::Recording && phase != Phase::Choosing) {
      out.voiceOff = out.voiceOff || sent();
      start(now, out);
      return out;
    }
  }
  if (in.wifi && !wifiSeen_) {
    wifiSeen_ = true;
    wifiAt_ = now;
  }

  if (phase == Phase::Recording) {
    if (in.tapped && in.heard == SpeechEnd::Heard::Waiting && now - since_ < kMistakeMs) {
      out.stopRecording = out.cancel = true;
      finish(now);
    } else if (in.heard == SpeechEnd::Heard::Nothing) {
      out.stopRecording = out.cancel = true;
      stopWith("I didn't hear anything", now);
    } else if (in.tapped || in.heard == SpeechEnd::Heard::Finished || !in.recording) {
      out.stopRecording = true;
      phase = Phase::Choosing;
      since_ = now;
    }
  } else if (phase == Phase::Choosing) {
    if (in.brain == BrainState::Ready) {
      out.ask = true;
      phase = Phase::Sending;
    } else if (now - since_ >= kChooseMs || (wifiSeen_ && now - since_ >= kConnectMs && now - wifiAt_ >= kConnectMs)) {
      out.cancel = true;
      stopWith("I can't think right now: no connection to your PC", now);
    }
  } else if (sent()) {
    // The voice starts with the first sentence that has one, before its words are due.
    if (!silent_ && !voiceStarted_ && soundEnd_ > 0) voiceStarted_ = out.voiceOn = true;
    show(now, in.played);
  }

  if (phase == Phase::Idle && !view_.words.empty() && now - wordsSince_ >= wordsFor_) view_.words.clear();
  if (phase == Phase::Idle) {
    const bool failed = (problem_ && !view_.words.empty()) || (apart_ && now - apartAt_ >= kApartMs);
    view_.mood = failed ? HeadMood::Sad : woke_ ? HeadMood::Happy : HeadMood::Neutral;
  }
  view_.confirmId = confirms_.empty() ? "" : confirms_.front().id;
  view_.confirmText = confirms_.empty() ? "" : confirms_.front().text;
  view_.confirmWhole = confirms_.empty() || confirms_.front().whole;
  view_.busy = phase != Phase::Idle || !view_.words.empty();
  return out;
}

void Turn::receive(const BrainEvent& event, uint32_t now, TurnActions& out) {
  Phase& phase = view_.phase;
  switch (event.kind) {
    case BrainEvent::Lost:
      if (phase == Phase::Sending) {
        stopWith("I couldn't reach your PC", now);
      } else if (sent()) {
        out.voiceOff = true;
        stopWith("I lost contact with your PC. Check there before asking again", now);
      }
      return;
    case BrainEvent::Confirm:
      if (sent()) {
        bool lost = false;
        const std::string text = screenText(event.text, &lost);
        confirms_.push_back({event.id, text, event.whole && !lost});
      }
      return;
    case BrainEvent::Closed:
      confirms_.erase(std::remove_if(confirms_.begin(), confirms_.end(), [&](const Confirming& c) { return c.id == event.id; }),
                      confirms_.end());
      return;
    default: break;
  }
  if (event.turn != number_) return;
  if (event.kind == BrainEvent::Sent && phase == Phase::Sending) {
    phase = Phase::Waiting;
  } else if (event.kind == BrainEvent::Say && sent()) {
    sayings_.push_back({screenText(event.text), event.mood, event.at, event.samples, false});
    soundEnd_ = event.at + event.samples;
  } else if (event.kind == BrainEvent::Note && sent()) {
    sayings_.push_back({screenText(event.text), HeadMood::Sad, soundEnd_, 0, true});
  } else if (event.kind == BrainEvent::Done && sent()) {
    out.voiceOff = true;
    finish(now);
  }
}

/// Shows every sentence whose time has come.
void Turn::show(uint32_t now, uint32_t played) {
  while (!sayings_.empty() && played >= sayings_.front().at) {
    const Saying& next = sayings_.front();
    const bool read = silent_ || !next.samples;
    if (read && (written_ || silent_) && !view_.words.empty()) {
      view_.words += " " + next.text;
    } else if (!next.text.empty()) {
      view_.words = next.text;
    }
    written_ = read;
    problem_ = problem_ || next.problem;
    view_.mood = problem_ ? HeadMood::Sad : next.mood;
    view_.phase = Phase::Replying;
    since_ = now;
    sayings_.pop_front();
  }
  if (played < soundEnd_) since_ = now;
  if (view_.phase == Phase::Replying && sayings_.empty() && now - since_ >= kThinkingMs) view_.phase = Phase::Waiting;
}

void Turn::start(uint32_t now, TurnActions& out) {
  view_ = TurnView();
  view_.phase = Phase::Recording;
  view_.busy = true;
  number_++;
  since_ = now;
  wifiSeen_ = silent_ = voiceStarted_ = written_ = problem_ = false;
  soundEnd_ = 0;
  sayings_.clear();
  confirms_.clear();
  out.record = true;
}

void Turn::finish(uint32_t now) {
  view_.phase = Phase::Idle;
  view_.mood = problem_ ? HeadMood::Sad : HeadMood::Neutral;
  sayings_.clear();
  confirms_.clear();
  wordsSince_ = now;
  wordsFor_ = written_ || silent_ ? kReadMs + kReadLetterMs * static_cast<uint32_t>(view_.words.size()) : kSaidMs;
}

void Turn::stopWith(const char* words, uint32_t now) {
  view_.words = words;
  written_ = problem_ = true;
  finish(now);
}

void Turn::cannotRecord(uint32_t now) { stopWith("My microphone isn't working", now); }

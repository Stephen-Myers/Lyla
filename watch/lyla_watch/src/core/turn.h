#pragma once
#include <cstdint>
#include <deque>
#include <string>
#include <vector>

#include "brain.h"
#include "speech_end.h"

struct TurnInput {
  uint32_t now = 0;
  bool tapped = false, screenOff = false, screenOn = false, alarm = false;  // each happened just now
  bool recording = false;                                 // the recorder is still running
  SpeechEnd::Heard heard = SpeechEnd::Heard::Waiting;
  bool wifi = false;
  BrainState brain = BrainState::Off;
  uint32_t played = 0;  // how much of this turn's sound has been heard
  enum class Answer { None, Declined, Confirmed } answer = Answer::None;
  const BrainEvent* event = nullptr;
};

/// What to do now, in this order.
struct TurnActions {
  bool stopRecording = false;
  bool voiceOff = false;  // stop her voice, and let the rest of this turn's sound go by
  bool cancel = false;    // Brain::cancel
  bool record = false;    // Brain::listen, and start recording
  bool ask = false;       // Brain::ask with number()
  bool voiceOn = false;   // start playing this turn's sound
  std::string answered;   // Brain::answer with this id, unless empty
  bool accepted = false;
};

struct TurnView {
  enum class Phase { Idle, Recording, Choosing, Sending, Waiting, Replying } phase = Phase::Idle;
  std::string words;
  HeadMood mood = HeadMood::Neutral;  // happy after waking; sad when something failed, or the PC stays away
  /// A question to confirm or decline, unless `confirmId` is empty.
  std::string confirmId, confirmText;
  bool confirmWhole = true;
  bool busy = false;  // the screen should stay on
};

/// One question and its answer. Decides everything; touches no hardware.
class Turn {
 public:
  TurnActions update(const TurnInput& in);
  const TurnView& view() const { return view_; }
  uint32_t number() const { return number_; }
  /// `record` or `voiceOn` could not be done.
  void cannotRecord(uint32_t now);
  void cannotSpeak() { silent_ = true; }

 private:
  using Phase = TurnView::Phase;
  struct Saying {
    std::string text;
    HeadMood mood;
    uint32_t at, samples;
    bool problem;
  };
  struct Confirming {
    std::string id, text;
    bool whole;
  };
  void start(uint32_t now, TurnActions& out);
  void finish(uint32_t now);
  void stopWith(const char* words, uint32_t now);
  void write(const std::string& text, uint32_t now);
  void receive(const BrainEvent& event, uint32_t now, TurnActions& out);
  void show(uint32_t now, uint32_t played);
  bool sent() const { return view_.phase == Phase::Waiting || view_.phase == Phase::Replying; }

  TurnView view_;
  uint32_t number_ = 0;
  uint32_t since_ = 0;          // when Recording or Choosing began, or she last said something
  uint32_t wifiAt_ = 0;         // when Wi-Fi was first there
  bool wifiSeen_ = false;
  bool silent_ = false, voiceStarted_ = false;
  bool written_ = false;        // `words` are being read, not heard
  bool problem_ = false;        // something went wrong in this turn, and `words` say so
  bool apart_ = false;          // the PC should be there but isn't, since apartAt_
  uint32_t apartAt_ = 0;
  bool woke_ = false;           // the screen came on at wokeAt_, not long ago
  uint32_t wokeAt_ = 0;
  uint32_t wordsSince_ = 0, wordsFor_ = 0;
  uint32_t soundEnd_ = 0;
  std::deque<Saying> sayings_;
  std::vector<Confirming> confirms_;
};

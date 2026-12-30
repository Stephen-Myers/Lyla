#include "turn.h"

#include "check.h"

using Phase = TurnView::Phase;
using Heard = SpeechEnd::Heard;

/// A turn with a clock, a connection and a recorder.
struct Rig {
  Turn turn;
  TurnInput in;
  explicit Rig(uint32_t now = 1000) {
    in.now = now;
    in.wifi = true;
    in.brain = BrainState::Ready;
  }
  TurnActions step(uint32_t ms = 10) {
    in.now += ms;
    const TurnActions out = turn.update(in);
    if (out.record) in.recording = true, in.heard = Heard::Waiting;
    if (out.stopRecording) in.recording = false;
    if (out.ask) in.played = 0;
    in.tapped = in.screenOff = in.screenOn = in.alarm = false;
    in.answer = TurnInput::Answer::None;
    in.event = nullptr;
    return out;
  }
  TurnActions tap() { return in.tapped = true, step(); }
  TurnActions hear(Heard heard) { return in.heard = heard, step(); }
  TurnActions tell(BrainEvent event) {
    if (!event.turn) event.turn = turn.number();
    in.event = &event;
    return step();
  }
  TurnActions say(const char* text, uint32_t at, uint32_t samples, HeadMood mood = HeadMood::Neutral) {
    BrainEvent e{BrainEvent::Say};
    e.text = text, e.at = at, e.samples = samples, e.mood = mood;
    return tell(e);
  }
  /// Up to the point where the PC has the question.
  void askAway() {
    tap();
    hear(Heard::Speaking);
    hear(Heard::Finished);
    step();
    tell({BrainEvent::Sent});
  }
  Phase phase() const { return turn.view().phase; }
  std::string words() const { return turn.view().words; }
  HeadMood mood() const { return turn.view().mood; }
};

static void wholeTurn(uint32_t start) {
  Rig r(start);
  CHECK(!r.step().record && r.phase() == Phase::Idle && !r.turn.view().busy);
  CHECK(r.tap().record && r.phase() == Phase::Recording && r.turn.view().busy);
  CHECK(!r.hear(Heard::Speaking).stopRecording);
  CHECK(r.hear(Heard::Finished).stopRecording);
  CHECK(r.phase() == Phase::Choosing && r.turn.view().busy);
  CHECK(r.step().ask && r.phase() == Phase::Sending && r.turn.number() == 1);
  CHECK(!r.step().ask);
  r.tell({BrainEvent::Sent});
  CHECK(r.phase() == Phase::Waiting && r.turn.view().busy);
  // The voice starts once; each sentence shows when its sound begins.
  CHECK(r.say("One.", 0, 16000, HeadMood::Happy).voiceOn);
  CHECK(r.phase() == Phase::Replying && r.words() == "One." && r.turn.view().mood == HeadMood::Happy);
  CHECK(!r.say("Two.", 16000, 8000).voiceOn);
  r.in.played = 15999;
  r.step(1000);
  CHECK(r.words() == "One.");
  r.in.played = 16000;
  r.step();
  CHECK(r.words() == "Two." && r.turn.view().mood == HeadMood::Neutral);
  // Nothing left to say and not finished: she is thinking again, but not for a short gap.
  r.in.played = 24000;
  r.step();
  r.step(500);
  CHECK(r.phase() == Phase::Replying);
  r.step(1000);
  CHECK(r.phase() == Phase::Waiting && r.words() == "Two.");
  CHECK(r.tell({BrainEvent::Done}).voiceOff);
  CHECK(r.phase() == Phase::Idle && r.words() == "Two.");
  r.step(3900);
  CHECK(r.words() == "Two.");
  r.step(200);
  CHECK(r.words().empty() && !r.turn.view().busy);
}

int main() {
  wholeTurn(1000);
  wholeTurn(0xFFFFFFFFu - 2000);  // the clock's counter starts again on the way

  {  // a tap ends the question too, and so does a full recorder
    Rig r;
    r.tap();
    r.step(1000);
    CHECK(r.tap().stopRecording && r.phase() == Phase::Choosing);
    Rig twice;  // by accident
    twice.tap();
    const TurnActions out = twice.tap();
    CHECK(out.stopRecording && out.cancel && twice.phase() == Phase::Idle && twice.words().empty());
    Rig full;
    full.tap();
    full.in.recording = false;
    full.step();
    CHECK(full.phase() == Phase::Choosing);
  }
  {  // nobody spoke
    Rig r;
    r.tap();
    const TurnActions out = r.hear(Heard::Nothing);
    CHECK(out.stopRecording && out.cancel && r.phase() == Phase::Idle && r.words() == "I didn't hear anything");
    r.step(6000);
    CHECK(r.words().empty());
  }
  {  // no connection: 1.5 s once there is Wi-Fi
    Rig r;
    r.in.brain = BrainState::Connecting;
    r.tap();
    r.hear(Heard::Finished);
    r.step(1400);
    CHECK(r.phase() == Phase::Choosing);
    CHECK(r.step(200).cancel);
    CHECK(r.phase() == Phase::Idle && r.words() == "I can't think right now: no connection to your PC");
  }
  {  // Wi-Fi comes late, then the PC
    Rig r;
    r.in.brain = BrainState::Off;
    r.in.wifi = false;
    r.tap();
    r.hear(Heard::Finished);
    r.step(5000);
    r.in.wifi = true;
    r.step();
    r.step(1400);
    CHECK(r.phase() == Phase::Choosing);
    r.in.brain = BrainState::Ready;
    CHECK(r.step().ask);
  }
  {  // no Wi-Fi at all: 8 s
    Rig r;
    r.in.wifi = false;
    r.in.brain = BrainState::Off;
    r.tap();
    r.hear(Heard::Finished);
    r.step(7900);
    CHECK(r.phase() == Phase::Choosing);
    r.step(200);
    CHECK(r.phase() == Phase::Idle && !r.words().empty());
  }
  {  // a tap while she is busy starts the next question, and the old one changes nothing
    Rig r;
    r.askAway();
    r.say("One.", 0, 16000);
    const TurnActions out = r.tap();
    CHECK(out.voiceOff && out.record && r.phase() == Phase::Recording && r.words().empty());
    BrainEvent late{BrainEvent::Say, 1};
    late.text = "Old.";
    r.tell(late);
    r.tell({BrainEvent::Done, 1});
    CHECK(r.phase() == Phase::Recording && r.words().empty() && r.turn.number() == 2);
    r.hear(Heard::Finished);
    CHECK(r.step().ask);
    CHECK(r.tap().record && r.turn.number() == 3);  // while sending
    r.hear(Heard::Finished);
    r.step();
    r.tell({BrainEvent::Sent, 2});
    CHECK(r.phase() == Phase::Sending);
    r.tell({BrainEvent::Sent});
    CHECK(r.tap().record);  // while waiting
  }
  {  // losing the PC, before and after it has the question
    Rig r;
    r.tap();
    r.tell({BrainEvent::Lost});
    CHECK(r.phase() == Phase::Recording);
    r.hear(Heard::Finished);
    r.step();
    r.tell({BrainEvent::Lost});
    CHECK(r.phase() == Phase::Idle && r.words() == "I couldn't reach your PC");
    r.askAway();
    CHECK(r.tell({BrainEvent::Lost}).voiceOff);
    CHECK(r.phase() == Phase::Idle && r.words() == "I lost contact with your PC. Check there before asking again");
    r.step(10000);
    r.tell({BrainEvent::Lost});
    CHECK(r.words().empty());
  }
  {  // an alarm: her words still come, together, and stay long enough to read
    Rig r;
    r.askAway();
    r.say("One.", 0, 16000);
    r.in.alarm = true;
    CHECK(r.step().voiceOff && r.phase() == Phase::Replying);
    CHECK(!r.say("Two.", 16000, 16000).voiceOn);
    r.in.played = 32000;
    r.step();
    CHECK(r.words() == "One. Two.");
    r.say("Three.", 32000, 100);
    CHECK(r.words() == "One. Two. Three.");
    r.tell({BrainEvent::Done});
    r.step(3900);
    CHECK(!r.words().empty() && r.turn.view().busy);
    r.step(300);
    CHECK(r.words().empty());
    Rig early;
    early.askAway();
    early.in.alarm = true;
    early.step();
    CHECK(!early.say("One.", 0, 16000).voiceOn && early.words() == "One.");
    Rig recording;
    recording.tap();
    recording.in.alarm = true;
    const TurnActions out = recording.step();
    CHECK(out.stopRecording && out.cancel && recording.phase() == Phase::Idle);
  }
  {  // the button
    Rig r;
    r.tap();
    r.in.screenOff = true;
    TurnActions out = r.step();
    CHECK(out.stopRecording && out.cancel && r.phase() == Phase::Idle);
    r.askAway();
    r.say("One.", 0, 16000);
    r.in.screenOff = true;
    out = r.step();
    CHECK(out.voiceOff && !out.cancel && r.phase() == Phase::Idle && r.words().empty() && !r.turn.view().busy);
    CHECK(!r.say("Two.", 16000, 1).voiceOn && r.words().empty());
  }
  {  // words without a voice, and a problem on the PC
    Rig r;
    r.askAway();
    CHECK(!r.say("One.", 0, 0).voiceOn);
    r.say("Two.", 0, 0);
    BrainEvent note{BrainEvent::Note};
    note.text = "A problem";
    r.tell(note);
    CHECK(r.words() == "One. Two. A problem");
    // Her voice stopped working half way: the rest waits for what is still playing.
    Rig half;
    half.askAway();
    half.say("One.", 0, 16000);
    half.say("Two.", 16000, 0);
    CHECK(half.words() == "One.");
    half.in.played = 16000;
    half.step();
    CHECK(half.words() == "Two.");
    // The end of the sound and "done" seen in the same look: the rest must still show.
    Rig late;
    late.askAway();
    late.say("One.", 0, 16000);
    late.say("Two.", 16000, 0);
    late.in.played = 16000;
    BrainEvent done{BrainEvent::Done};
    late.tell(done);
    CHECK(late.phase() == Phase::Idle && late.words() == "Two.");
    // Cut off before that: what wasn't due stays unsaid.
    Rig cut;
    cut.askAway();
    cut.say("One.", 0, 16000);
    cut.say("Two.", 16000, 0);
    cut.in.played = 8000;
    cut.tell(done);
    CHECK(cut.words() == "One.");
  }
  {  // only what the screen can draw
    Rig r;
    r.askAway();
    r.say("It’s 20° — “fine”", 0, 0);
    CHECK(r.words() == "It's 20° - \"fine\"");
    BrainEvent ask{BrainEvent::Confirm};
    ask.id = "a", ask.text = "Forget “tea” 👍?";
    r.tell(ask);
    CHECK(r.turn.view().confirmText == "Forget \"tea\" ?" && r.turn.view().confirmWhole);
    r.in.answer = TurnInput::Answer::Declined;
    r.step();
    ask.text = "Forget Привет?";  // letters are missing, so it can't be confirmed here
    r.tell(ask);
    CHECK(!r.turn.view().confirmWhole);
  }
  {  // a speaker or microphone that doesn't work
    Rig r;
    r.askAway();
    r.say("One.", 0, 16000);
    r.turn.cannotSpeak();
    r.say("Two.", 16000, 16000);
    r.in.played = 32000;
    r.step();
    CHECK(r.words() == "One. Two.");
    Rig deaf;
    deaf.tap();
    deaf.turn.cannotRecord(deaf.in.now);
    CHECK(deaf.phase() == Phase::Idle && deaf.words() == "My microphone isn't working");
  }
  {  // confirmations: one at a time, one answer each, and only a button answers
    Rig r;
    r.askAway();
    BrainEvent ask{BrainEvent::Confirm};
    ask.id = "a", ask.text = "Delete it?";
    r.tell(ask);
    ask.id = "b", ask.whole = false;
    r.tell(ask);
    CHECK(r.turn.view().confirmId == "a" && r.turn.view().confirmText == "Delete it?" && r.turn.view().confirmWhole);
    CHECK(!r.tap().record && r.phase() == Phase::Waiting);
    r.in.answer = TurnInput::Answer::Confirmed;
    const TurnActions out = r.step();
    CHECK(out.answered == "a" && out.accepted && r.turn.view().confirmId == "b" && !r.turn.view().confirmWhole);
    r.in.answer = TurnInput::Answer::Confirmed;
    CHECK(r.step().answered.empty());  // not all of it could be read
    BrainEvent closed{BrainEvent::Closed};
    closed.id = "b";
    r.tell(closed);
    CHECK(r.turn.view().confirmId.empty());
    r.in.answer = TurnInput::Answer::Declined;
    CHECK(r.step().answered.empty());
    CHECK(r.tap().record);
    r.tell(ask);  // while recording: it can only be about the turn before
    CHECK(r.turn.view().confirmId.empty());
  }
  {  // she looks sad for as long as she says what went wrong
    Rig deaf;
    deaf.tap();
    deaf.hear(Heard::Nothing);
    CHECK(deaf.mood() == HeadMood::Sad);
    deaf.step(20000);
    CHECK(deaf.words().empty() && deaf.mood() == HeadMood::Neutral);
    Rig alone;
    alone.in.brain = BrainState::Connecting;
    alone.tap();
    alone.hear(Heard::Finished);
    alone.step(1600);
    CHECK(alone.phase() == Phase::Idle && alone.mood() == HeadMood::Sad);
    CHECK(alone.tap().record && alone.mood() == HeadMood::Neutral);
    Rig lost;
    lost.askAway();
    lost.tell({BrainEvent::Lost});
    CHECK(lost.mood() == HeadMood::Sad);
    Rig broken;
    broken.turn.cannotRecord(broken.in.now);
    CHECK(broken.mood() == HeadMood::Sad);
  }
  {  // a problem on the PC, and the end of the turn right after it
    Rig r;
    r.askAway();
    r.say("Hello.", 0, 0, HeadMood::Happy);
    BrainEvent note{BrainEvent::Note};
    note.text = "I couldn't speak that aloud";
    r.tell(note);
    CHECK(r.mood() == HeadMood::Sad);
    r.tell({BrainEvent::Done});
    CHECK(r.phase() == Phase::Idle && !r.words().empty() && r.mood() == HeadMood::Sad);
    r.step(20000);
    CHECK(r.mood() == HeadMood::Neutral);
    // The next answer starts afresh.
    r.askAway();
    r.say("Fine.", 0, 0, HeadMood::Happy);
    r.tell({BrainEvent::Done});
    CHECK(r.mood() == HeadMood::Neutral);
  }
  {  // nothing asked, but no PC either: sad after 6 s, until it is back
    Rig r;
    r.in.brain = BrainState::Off;  // the screen is off
    r.step(60000);
    r.in.brain = BrainState::Connecting;
    r.step();
    r.step(5900);
    CHECK(r.mood() == HeadMood::Neutral);
    r.step(200);
    CHECK(r.mood() == HeadMood::Sad && r.words().empty() && !r.turn.view().busy);
    r.in.brain = BrainState::Ready;
    r.step();
    CHECK(r.mood() == HeadMood::Neutral);
    // A short gap doesn't show, and each gap counts from its own start.
    r.in.brain = BrainState::Connecting;
    r.step();
    r.step(3000);
    r.in.brain = BrainState::Ready;
    r.step();
    r.in.brain = BrainState::Connecting;
    r.step();
    r.step(4000);
    CHECK(r.mood() == HeadMood::Neutral);
    r.step(3000);
    CHECK(r.mood() == HeadMood::Sad);
    r.in.brain = BrainState::Off;
    r.step();
    CHECK(r.mood() == HeadMood::Neutral);
  }
  {  // happy to be awake again, for 4 s
    Rig r;
    CHECK(r.mood() == HeadMood::Neutral);
    r.in.screenOn = true;
    r.step();
    CHECK(r.mood() == HeadMood::Happy && !r.turn.view().busy);
    r.step(3900);
    CHECK(r.mood() == HeadMood::Happy);
    r.step(200);
    CHECK(r.mood() == HeadMood::Neutral);
    // The screen going off ends it, and a failure matters more.
    r.in.screenOn = true;
    r.step();
    r.in.screenOff = true;
    r.step();
    CHECK(r.mood() == HeadMood::Neutral);
    r.in.screenOn = true;
    r.step();
    r.tap();
    CHECK(r.mood() == HeadMood::Neutral);
    r.hear(Heard::Nothing);
    CHECK(r.mood() == HeadMood::Sad);
    // Waking up without the PC: happy at first, then sad.
    Rig alone;
    alone.in.brain = BrainState::Connecting;
    alone.in.screenOn = true;
    alone.step();
    CHECK(alone.mood() == HeadMood::Happy);
    alone.step(5000);
    CHECK(alone.mood() == HeadMood::Neutral);
    alone.step(1100);
    CHECK(alone.mood() == HeadMood::Sad);
  }
  return failures ? 1 : 0;
}

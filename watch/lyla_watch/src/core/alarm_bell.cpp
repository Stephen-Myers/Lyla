#include "alarm_bell.h"

static constexpr uint32_t kGiveUpMs = 10000;

void AlarmBell::fired(uint32_t nowMs) {
  pending_ = true;
  firedMs_ = nowMs;
}

AlarmBell::Action AlarmBell::next(bool audioIdle, uint32_t nowMs) {
  if (pending_ && nowMs - firedMs_ >= kGiveUpMs) pending_ = false;
  if (!pending_) return Action::None;
  return audioIdle ? Action::Ring : Action::StopSound;
}

void AlarmBell::rang() { pending_ = false; }

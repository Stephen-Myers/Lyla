#include "power_state.h"

/// The press that woke the watch is let go within this long, or it was a hold.
static constexpr uint32_t kWakePressMs = 2000;

PowerState::PowerState(uint32_t nowMs, uint32_t timeoutMs) : timeoutMs_(timeoutMs), lastActiveMs_(nowMs) {}

PowerDecision PowerState::update(const PowerInput& in) {
  // Subtracting first keeps every comparison right when the counter wraps.
  if (ignoreRelease_ && in.nowMs - wokeMs_ >= kWakePressMs) ignoreRelease_ = false;

  if (in.buttonReleased && ignoreRelease_) {
    ignoreRelease_ = false;
  } else if (in.buttonReleased) {
    on_ = !on_;
    lastActiveMs_ = in.nowMs;
  }
  if (on_) {
    if (in.touched || in.busy) lastActiveMs_ = in.nowMs;
    if (in.nowMs - lastActiveMs_ >= timeoutMs_) on_ = false;
  }
  return {on_, !on_ && !in.busy && !in.usbPower};
}

void PowerState::wokeUp(uint32_t nowMs, bool byButton) {
  on_ = true;
  lastActiveMs_ = wokeMs_ = nowMs;
  ignoreRelease_ = byButton;
}

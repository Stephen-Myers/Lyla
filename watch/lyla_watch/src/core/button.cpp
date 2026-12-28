#include "button.h"

static constexpr uint32_t kDebounceMs = 30;
static constexpr uint32_t kHoldMs = 1500;

bool Button::update(bool pressed, uint32_t nowMs) {
  if (pressed != raw_) {
    raw_ = pressed;
    rawSinceMs_ = nowMs;
  }
  if (raw_ == stable_ || nowMs - rawSinceMs_ < kDebounceMs) return false;
  stable_ = raw_;
  if (stable_) {
    pressedMs_ = rawSinceMs_;
    return false;
  }
  return rawSinceMs_ - pressedMs_ < kHoldMs;
}

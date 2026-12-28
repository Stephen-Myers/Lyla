#pragma once
#include <cstdint>

struct PowerInput {
  uint32_t nowMs;
  bool touched, buttonReleased, busy, usbPower;
};

struct PowerDecision {
  bool screenOn, sleepNow;
};

/// Decides when the screen is on and when the chip may sleep.
class PowerState {
 public:
  explicit PowerState(uint32_t nowMs, uint32_t timeoutMs = 15000);
  PowerDecision update(const PowerInput& in);
  /// The chip slept and is awake again.
  void wokeUp(uint32_t nowMs, bool byButton);

 private:
  uint32_t timeoutMs_, lastActiveMs_, wokeMs_ = 0;
  bool on_ = true;
  bool ignoreRelease_ = false;
};

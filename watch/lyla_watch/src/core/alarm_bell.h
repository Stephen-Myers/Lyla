#pragma once
#include <cstdint>

/// Makes sure an alarm is heard: it interrupts other sound, and tries again until the tone starts.
class AlarmBell {
 public:
  enum class Action { None, StopSound, Ring };
  void fired(uint32_t nowMs);
  Action next(bool audioIdle, uint32_t nowMs);
  /// The tone started.
  void rang();

 private:
  bool pending_ = false;
  uint32_t firedMs_ = 0;
};

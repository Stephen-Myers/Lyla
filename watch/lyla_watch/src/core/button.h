#pragma once
#include <cstdint>

/// A debounced button. Long holds are left alone: they power the watch off.
class Button {
 public:
  /// True once, when a short press is let go.
  bool update(bool pressed, uint32_t nowMs);

  /// Pressed, or a release not yet settled.
  bool down() const { return raw_ || stable_; }

 private:
  bool raw_ = false, stable_ = false;
  uint32_t rawSinceMs_ = 0, pressedMs_ = 0;
};

#pragma once
#include <cstddef>
#include <cstdint>

/// Holds sound between the task that brings it and the one that plays it. Lock around it.
class SoundRing {
 public:
  SoundRing(int16_t* storage, size_t capacity) : storage_(storage), capacity_(capacity) {}
  /// Returns how much fitted.
  size_t write(const int16_t* in, size_t count);
  /// Returns how much there was.
  size_t read(int16_t* out, size_t count);
  size_t held() const { return held_; }
  void clear() { held_ = 0; }

 private:
  int16_t* storage_;
  size_t capacity_, at_ = 0, held_ = 0;  // `at_` is the oldest sample
};

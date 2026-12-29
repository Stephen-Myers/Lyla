#pragma once
#include <cstdint>

/// Turns the loudness of speech into how far her mouth is open, whether the speech is quiet or loud.
class Mouth {
 public:
  /// `loudness` is 0 to 1, as from loudness() in audio_math.h. Returns 0 shut to 3 wide.
  int shape(float loudness, uint32_t now);
  /// For new speech: forgets how loud the last was.
  void reset() { *this = Mouth(); }

 private:
  bool started_ = false;
  float peak_ = 0;   // how loud it has been lately
  float noise_ = 0;  // how quiet it gets between words
  uint32_t at_ = 0;
  int shape_ = 0;
};

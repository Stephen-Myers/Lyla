#pragma once
#include <cstdint>

/// Hears from the loudness of a recording when somebody starts talking, and when they have finished.
class SpeechEnd {
 public:
  enum class Heard { Waiting, Speaking, Finished, Nothing };

  /// Give it every block of 20 ms, with `loudness` as from loudness() in audio_math.h.
  Heard update(float loudness, uint32_t now);

 private:
  bool started_ = false;
  uint32_t began_ = 0, at_ = 0, lastLoud_ = 0;
  float noise_ = 0;
  uint32_t loudMs_ = 0;
  Heard heard_ = Heard::Waiting;
};

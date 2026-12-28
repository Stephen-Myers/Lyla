#pragma once
#include <cstddef>
#include <cstdint>

/// Averages left and right. `frames` counts pairs.
void stereoToMono(const int16_t* in, size_t frames, int16_t* out);
void monoToStereo(const int16_t* in, size_t frames, int16_t* out);
/// Root mean square, 0 to 1.
float loudness(const int16_t* samples, size_t count);
/// Removes what is far below a voice, such as the microphone's slow drift. For AUDIO_RATE sound,
/// given block after block.
class LowCut {
 public:
  void run(int16_t* samples, size_t count);

 private:
  bool started_ = false;
  float in_[2] = {}, out_[2] = {};
};
/// `level` is the peak, 0 to 1.
void sine(int16_t* out, size_t count, int hz, float level, int sampleRate);

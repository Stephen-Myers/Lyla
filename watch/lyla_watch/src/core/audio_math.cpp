#include "audio_math.h"

#include <cmath>

void stereoToMono(const int16_t* in, size_t frames, int16_t* out) {
  for (size_t i = 0; i < frames; i++) {
    out[i] = static_cast<int16_t>((static_cast<int32_t>(in[i * 2]) + in[i * 2 + 1]) / 2);
  }
}

void monoToStereo(const int16_t* in, size_t frames, int16_t* out) {
  for (size_t i = 0; i < frames; i++) out[i * 2] = out[i * 2 + 1] = in[i];
}

float loudness(const int16_t* samples, size_t count) {
  if (!count) return 0.0f;
  double sum = 0;
  for (size_t i = 0; i < count; i++) sum += static_cast<double>(samples[i]) * samples[i];
  return static_cast<float>(std::sqrt(sum / count) / 32768.0);
}

void sine(int16_t* out, size_t count, int hz, float level, int sampleRate) {
  const double step = 2 * 3.14159265358979 * hz / sampleRate;
  for (size_t i = 0; i < count; i++) out[i] = static_cast<int16_t>(std::sin(step * i) * level * 32767);
}

void LowCut::run(int16_t* samples, size_t count) {
  // Two gentle 80 Hz filters in a row: 1 / (1 + 2 pi 80 / 16000).
  constexpr float kKeep = 0.96954f;
  for (size_t i = 0; i < count; i++) {
    float value = samples[i];
    if (!started_) {
      in_[0] = value;  // so that starting off-centre isn't itself a jolt
      started_ = true;
    }
    for (int stage = 0; stage < 2; stage++) {
      out_[stage] = kKeep * (out_[stage] + value - in_[stage]);
      in_[stage] = value;
      value = out_[stage];
    }
    samples[i] = static_cast<int16_t>(std::fmin(std::fmax(value, -32768.0f), 32767.0f));
  }
}

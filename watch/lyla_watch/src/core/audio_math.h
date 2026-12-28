#pragma once
#include <cstddef>
#include <cstdint>

/// Averages left and right. `frames` counts pairs.
void stereoToMono(const int16_t* in, size_t frames, int16_t* out);
void monoToStereo(const int16_t* in, size_t frames, int16_t* out);
/// Root mean square, 0 to 1.
float loudness(const int16_t* samples, size_t count);
/// `level` is the peak, 0 to 1.
void sine(int16_t* out, size_t count, int hz, float level, int sampleRate);

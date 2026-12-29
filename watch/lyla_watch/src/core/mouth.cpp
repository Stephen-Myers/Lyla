#include "mouth.h"

#include <algorithm>
#include <cmath>

static constexpr float kForgetMs = 1200;  // how fast an earlier, louder word stops counting
static constexpr float kNoiseMs = 3000;   // how slowly a steady sound comes to count as noise
static constexpr float kFloor = 0.002f;   // a quiet room measures 0.0005; anything near it isn't speech
static constexpr float kOverNoise = 3;    // speech is at least this much louder than the noise
// Shares of the loudest speech lately where the mouth opens further, and how far past one it takes to change.
static constexpr float kSteps[] = {0.3f, 0.5f, 0.75f};
static constexpr float kMargin = 0.04f;

int Mouth::shape(float loudness, uint32_t now) {
  const float passed = started_ ? static_cast<float>(now - at_) : 0;
  if (!started_) noise_ = loudness;
  started_ = true;
  at_ = now;
  peak_ = std::max(loudness, peak_ * std::exp(-passed / kForgetMs));
  noise_ = std::min(loudness, noise_ + (loudness - noise_) * (1 - std::exp(-passed / kNoiseMs)));
  const float share = (loudness - noise_) / std::max({peak_ - noise_, noise_ * kOverNoise, kFloor});
  while (shape_ < 3 && share > kSteps[shape_] + kMargin) shape_++;
  while (shape_ > 0 && share < kSteps[shape_ - 1] - kMargin) shape_--;
  return shape_;
}

#include "mouth.h"

#include <algorithm>
#include <cmath>

static constexpr float kForgetMs = 1200;  // how fast an earlier, louder word stops counting
static constexpr float kFloor = 0.002f;   // a quiet room measures 0.0005; anything near it isn't speech
// Shares of the recent peak where the mouth opens further, and how far past one it takes to change.
static constexpr float kSteps[] = {0.3f, 0.5f, 0.75f};
static constexpr float kMargin = 0.04f;

int Mouth::shape(float loudness, uint32_t now) {
  peak_ = std::max({loudness, peak_ * std::exp(-static_cast<float>(now - at_) / kForgetMs), kFloor});
  at_ = now;
  const float share = loudness / peak_;
  while (shape_ < 3 && share > kSteps[shape_] + kMargin) shape_++;
  while (shape_ > 0 && share < kSteps[shape_ - 1] - kMargin) shape_--;
  return shape_;
}

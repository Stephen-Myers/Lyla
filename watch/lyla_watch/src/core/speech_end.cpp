#include "speech_end.h"

#include <algorithm>
#include <cmath>

static constexpr float kNoiseMs = 5000;     // how slowly a steady sound comes to count as noise
static constexpr float kFloor = 0.002f;     // a quiet room measures 0.0005
static constexpr float kOverNoise = 2.5f;   // speech is at least this much louder than the noise
static constexpr uint32_t kSpeechMs = 150;  // shorter sounds are knocks and clicks
static constexpr uint32_t kSilenceMs = 800, kNothingMs = 6000;

SpeechEnd::Heard SpeechEnd::update(float loudness, uint32_t now) {
  if (heard_ == Heard::Finished || heard_ == Heard::Nothing) return heard_;
  if (!started_) {
    started_ = true;
    began_ = at_ = now;
    noise_ = loudness;
  }
  const uint32_t passed = now - at_;
  at_ = now;
  noise_ = std::min(loudness, noise_ + (loudness - noise_) * (1 - std::exp(-static_cast<float>(passed) / kNoiseMs)));
  const bool loud = loudness > std::max(noise_ * kOverNoise, kFloor);
  if (loud) lastLoud_ = now;

  if (heard_ == Heard::Speaking) {
    if (now - lastLoud_ >= kSilenceMs) heard_ = Heard::Finished;
    return heard_;
  }
  // Words have short dips in them, so quiet takes away only half as fast.
  loudMs_ = loud ? loudMs_ + passed : loudMs_ - std::min(loudMs_, passed / 2);
  if (loudMs_ >= kSpeechMs) {
    heard_ = Heard::Speaking;
  } else if (now - began_ >= kNothingMs) {
    heard_ = Heard::Nothing;
  }
  return heard_;
}

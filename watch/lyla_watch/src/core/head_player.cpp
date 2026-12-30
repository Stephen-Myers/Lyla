#include "head_player.h"

#include <algorithm>

// These describe the image pack; shared/watchHead.ts has the same numbers.
static constexpr int kLoop = 60, kSteps = 5, kEntryGap = 15, kEntries = 4;
static constexpr int kFirstStep = 3 * kLoop;

static constexpr uint32_t kLongGapMs = 5000;  // the screen was off: carry on rather than catch up
static constexpr int kBlinkMin = 2 * HeadPlayer::kFps, kBlinkMax = 6 * HeadPlayer::kFps;

HeadFrame HeadPlayer::at(uint32_t now, int mouthShape) {
  if (started_) {
    const uint32_t passed = now - askedAt_;
    owed_ = passed > kLongGapMs ? 1000 : owed_ + passed * kFps;
    for (; owed_ >= 1000; owed_ -= 1000) step();
  }
  started_ = true;
  askedAt_ = now;
  const int lid = blink_ < 0 ? 0 : blink_ == 1 ? 2 : 1;
  return {body(), mood_, lid, std::clamp(mouthShape, 0, 3)};
}

void HeadPlayer::step() {
  stepBody();
  stepEyes();
}

void HeadPlayer::stepBody() {
  if (moving_) {
    // Forwards into the pose, or backwards out of it as soon as another is wanted.
    stage_ += target_ == pose_ ? 1 : -1;
    if (stage_ >= 0 && stage_ < kSteps) return;
    moving_ = false;
    place_ = entry_ * kEntryGap;
    if (stage_ < 0) {
      pose_ = HeadPose::Idle;
    } else {
      place_ += kSteps;
    }
    return;
  }
  if (target_ != pose_) {
    // From a loop, only certain places have steps out of it.
    const bool idle = pose_ == HeadPose::Idle;
    const int from = idle ? place_ : place_ - kSteps;
    if (from >= 0 && from % kEntryGap == 0 && mood_ == 0) {
      entry_ = from / kEntryGap;
      stage_ = idle ? 0 : kSteps - 1;
      if (idle) pose_ = target_;
      moving_ = true;
      return;
    }
  }
  place_ = (place_ + 1) % kLoop;
}

void HeadPlayer::stepEyes() {
  if (blink_ >= 0 && ++blink_ > 2) blink_ = -1;
  untilBlink_--;
  // A new mood waits for closed eyes, so ask for a blink now.
  if (blink_ < 0 && (untilBlink_ <= 0 || mood_ != moodWanted())) {
    blink_ = 0;
    const int last = gap_;
    while (gap_ == last) {
      random_ ^= random_ << 13;
      random_ ^= random_ >> 17;
      random_ ^= random_ << 5;
      gap_ = kBlinkMin + static_cast<int>(random_ % (kBlinkMax - kBlinkMin + 1));
    }
    untilBlink_ = gap_;
  }
  if (blink_ == 1) mood_ = moodWanted();
}

int HeadPlayer::body() const {
  const int pose = static_cast<int>(pose_);
  if (!moving_) return pose * kLoop + place_;
  return kFirstStep + ((pose - 1) * kEntries + entry_) * kSteps + stage_;
}

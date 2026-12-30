#pragma once
#include <cstdint>

enum class HeadPose { Idle, Listening, Thinking };
/// In the image pack's order.
enum class HeadMood { Neutral, Happy, Sad, Angry, Surprised, Relaxed };

/// Which pictures make up her head: a body, with these eyes and this mouth on top.
struct HeadFrame {
  int body = 0, mood = 0, lid = 0, mouth = 0;
};

/// Chooses her pictures as time passes: swaying, blinking, and moving between poses without a jump.
/// The numbers of the bodies are those of bodyList() in shared/watchHead.ts.
class HeadPlayer {
 public:
  static constexpr int kFps = 15;
  static constexpr int kBodies = 220;

  explicit HeadPlayer(uint32_t seed) : random_(seed | 1) {}
  void pose(HeadPose target) { target_ = target; }
  void mood(HeadMood target) { moodTarget_ = static_cast<int>(target); }
  /// Call as often as you like; the picture changes 15 times a second. `mouthShape` is 0 shut to 3 wide.
  HeadFrame at(uint32_t now, int mouthShape);

 private:
  void step();
  /// The mood to show now: only the idle pose has pictures of moods.
  int moodWanted() const { return pose_ == HeadPose::Idle && target_ == HeadPose::Idle ? moodTarget_ : 0; }
  void stepBody();
  void stepEyes();
  int body() const;

  HeadPose target_ = HeadPose::Idle;
  bool started_ = false;
  uint32_t askedAt_ = 0, owed_ = 0;  // owed: thousandths of a picture not yet shown

  // Either in the loop of `pose_`, or on the way between idle and `pose_`.
  HeadPose pose_ = HeadPose::Idle;
  bool moving_ = false;
  int place_ = 0;  // in the loop
  int entry_ = 0, stage_ = 0;

  uint32_t random_;
  int moodTarget_ = 0, mood_ = 0;
  int untilBlink_ = 45, gap_ = 0;
  int blink_ = -1;  // 0 to 2 while blinking
};

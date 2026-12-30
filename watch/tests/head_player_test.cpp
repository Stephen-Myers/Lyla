#include "head_player.h"

#include <vector>

#include "check.h"

/// Runs the player one picture at a time.
struct Show {
  HeadPlayer player{7};
  uint32_t start, shown = 0;
  explicit Show(uint32_t from) : start(from) {}
  uint32_t now() const { return start + static_cast<uint32_t>((static_cast<uint64_t>(shown) * 1000 + HeadPlayer::kFps - 1) / HeadPlayer::kFps); }
  HeadFrame next(int mouth = 0) {
    const HeadFrame frame = player.at(now(), mouth);
    shown++;
    return frame;
  }
  HeadFrame until(int body, int limit = 200) {
    HeadFrame frame;
    do frame = next();
    while (frame.body != body && --limit);
    return frame;
  }
};

/// Whether `to` may follow `from` without a visible jump: the next one along, either way, in the same
/// clip, or where a clip of steps meets a loop.
static bool follows(int from, int to) {
  const auto place = [](int body, int& clip, int& at) {
    clip = body < 180 ? body / 60 : 3 + (body - 180) / 5;
    at = body < 180 ? body % 60 : (body - 180) % 5;
  };
  int fromClip, fromAt, toClip, toAt;
  place(from, fromClip, fromAt);
  place(to, toClip, toAt);
  if (fromClip == toClip) return fromClip < 3 ? toAt == (fromAt + 1) % 60 : toAt == fromAt + 1 || toAt == fromAt - 1;
  if (fromClip < 3 && toClip < 3) return false;
  if (toClip < 3) return follows(to, from);
  const int entry = (toClip - 3) % 4 * 15, loop = (toClip - 3) / 4 + 1;
  return (toAt == 0 && fromClip == 0 && fromAt == entry) || (toAt == 4 && fromClip == loop && fromAt == entry + 5);
}

static void everything(uint32_t from) {
  {  // idle_loops
    Show show(from);
    for (int i = 0; i < 130; i++) CHECK(show.next().body == i % 60);
  }
  {  // asking twice within one picture changes nothing
    Show show(from);
    show.next();
    const int body = show.next().body;
    CHECK(show.player.at(show.now() - 60, 0).body == body);
  }
  {  // slow_drawing_skips_not_slows
    HeadPlayer player(7);
    CHECK(player.at(from, 0).body == 0);
    const int body = player.at(from + 300, 0).body;
    CHECK(body == 4 || body == 5);
    CHECK(player.at(from + 3000, 0).body == 45);
  }
  {  // long_gap_resumes
    HeadPlayer player(7);
    player.at(from, 0);
    CHECK(player.at(from + 600000, 0).body <= 1);
    CHECK(player.at(from + 600000 + 70, 0).body <= 2);
  }
  {  // pose_starts_at_an_entry
    Show show(from);
    show.until(7);
    show.player.pose(HeadPose::Listening);
    for (int body = 8; body <= 15; body++) CHECK(show.next().body == body);
    for (int body = 185; body < 190; body++) CHECK(show.next().body == body);
    CHECK(show.next().body == 80);
    CHECK(show.next().body == 81);
    // And back by the same steps.
    show.player.pose(HeadPose::Idle);
    show.until(95);
    for (int body = 194; body >= 190; body--) CHECK(show.next().body == body);
    CHECK(show.next().body == 30);
  }
  {  // newest_pose_wins
    Show show(from);
    show.player.pose(HeadPose::Listening);
    int last = show.until(182).body;
    show.player.pose(HeadPose::Thinking);
    bool idle = false, thinking = false;
    for (int i = 0; i < 60; i++) {
      const int body = show.next().body;
      CHECK(follows(last, body));
      idle |= body < 60;
      thinking = body >= 120 && body < 180;
      last = body;
    }
    CHECK(idle && thinking);
    // However often it changes, she never jumps.
    const HeadPose poses[] = {HeadPose::Idle, HeadPose::Thinking, HeadPose::Listening, HeadPose::Thinking, HeadPose::Idle};
    for (int i = 0; i < 900; i++) {
      if (i % 7 == 0) show.player.pose(poses[i / 7 % 5]);
      const int body = show.next().body;
      CHECK(follows(last, body));
      last = body;
    }
  }
  {  // blinks
    Show show(from);
    std::vector<int> starts;
    int before = 0;
    for (int i = 0; i < 3000; i++) {
      const int lid = show.next().lid;
      if (lid && !before) {
        starts.push_back(i);
        CHECK(lid == 1);
        CHECK(show.next().lid == 2);
        CHECK(show.next().lid == 1);
        CHECK(show.next().lid == 0);
        i += 3;
        before = 0;
      } else {
        before = lid;
      }
    }
    CHECK(starts.size() > 30);
    for (size_t i = 1; i < starts.size(); i++) {
      const int gap = starts[i] - starts[i - 1];
      CHECK(gap >= 2 * HeadPlayer::kFps && gap <= 6 * HeadPlayer::kFps);
      if (i > 1) CHECK(gap != starts[i - 1] - starts[i - 2]);
    }
  }
  {  // mood_changes_when_eyes_close
    Show show(from);
    for (int i = 0; i < 5; i++) show.next();
    int mood = 0;
    for (int target = 5; target >= 0; target--) {
      show.player.mood(static_cast<HeadMood>(target));
      int waited = 0;
      HeadFrame frame;
      do {
        frame = show.next();
        CHECK(frame.mood == mood || frame.lid == 2);
      } while (frame.mood == mood && ++waited < 20);
      CHECK(frame.mood == target);
      CHECK(waited * 1000 / HeadPlayer::kFps <= 300);
      mood = target;
      for (int i = 0; i < 4; i++) show.next();
    }
    // Still shown when drawing is too slow to catch the closed eyes.
    show.player.mood(HeadMood::Sad);
    show.next();
    show.shown += 8;
    CHECK(show.next().mood == static_cast<int>(HeadMood::Sad));
  }
  {  // only the idle pose has moods, so she lets go of one behind closed eyes before leaving it
    Show show(from);
    show.player.mood(HeadMood::Happy);
    HeadFrame last = show.until(6);
    CHECK(last.mood == static_cast<int>(HeadMood::Happy));
    show.player.pose(HeadPose::Thinking);
    int left = 0;
    for (int i = 0; i < 120; i++) {
      const HeadFrame frame = show.next();
      CHECK(follows(last.body, frame.body));
      if (frame.mood != last.mood) CHECK(frame.lid == 2);
      if (frame.body >= 60) CHECK(frame.mood == 0);
      if (frame.body < 60) left = i;
      last = frame;
    }
    CHECK(left < 25 && last.body >= 120 && last.body < 180);
    // Back again, and so is the mood, just as gently.
    show.player.pose(HeadPose::Idle);
    for (int i = 0; i < 120; i++) {
      const HeadFrame frame = show.next();
      if (frame.mood != last.mood) CHECK(frame.lid == 2 && frame.body < 60);
      last = frame;
    }
    CHECK(last.mood == static_cast<int>(HeadMood::Happy));
  }
  {  // mouth_moves_in_every_pose
    Show show(from);
    show.player.pose(HeadPose::Listening);
    for (int i = 0; i < 40; i++) CHECK(show.next(i % 4).mouth == i % 4);
    CHECK(show.next(-1).mouth == 0 && show.next(9).mouth == 3);
  }
}

int main() {
  everything(0);
  everything(5000);
  // clock_wraps: the millisecond counter starts again after 49 days.
  everything(0xFFFFFFFF - 200);
  everything(0xFFFFFFFF - 5000);
  return failures != 0;
}

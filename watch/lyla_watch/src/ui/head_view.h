#pragma once
#include <lvgl.h>

#include "../core/head_player.h"

/// Puts Lyla's head behind everything else on `parent`. False if the watch has no pictures of her.
bool headViewBegin(lv_obj_t* parent, void (*onTap)());
void headViewPose(HeadPose pose);
void headViewMood(HeadMood mood);
/// 0 shut to 3 wide.
void headViewMouth(int shape);
/// Call often while the screen is on, before LVGL draws: shows the newest finished picture.
void headViewRun();
/// Shuts her mouth and waits for that picture, so that she isn't caught in mid-word when the screen returns.
void headViewSettle();
/// Stops or restarts the drawing. Once this returns, a stopped head no longer uses the flash.
void headViewPause(bool paused);

struct HeadStats {
  int bodies;     // 0 without a head
  float fps;      // since the last time these were read
  int slowestMs;  // the longest one picture stayed
  int mouth;      // the widest shape
};
HeadStats headViewStats();

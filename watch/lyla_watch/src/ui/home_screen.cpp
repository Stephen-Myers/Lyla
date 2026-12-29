#include "home_screen.h"

#include <lvgl.h>

#include <cstring>

#include "head_view.h"

static constexpr int kOrb = 220;
static constexpr int kEdge = 30;  // clear of the rounded corners

static lv_obj_t *timeLabel, *dateLabel, *batteryLabel, *captionLabel, *orb, *core;
static bool hasHead = false;

static lv_obj_t* label(const lv_font_t* font, uint32_t color, lv_align_t align, int x, int y) {
  lv_obj_t* made = lv_label_create(lv_screen_active());
  lv_label_set_text(made, "");
  lv_obj_set_style_text_font(made, font, 0);
  lv_obj_set_style_text_color(made, lv_color_hex(color), 0);
  lv_obj_align(made, align, x, y);
  return made;
}

static lv_obj_t* circle(lv_obj_t* parent, int size) {
  lv_obj_t* made = lv_obj_create(parent);
  lv_obj_remove_style_all(made);
  lv_obj_set_size(made, size, size);
  lv_obj_set_style_radius(made, LV_RADIUS_CIRCLE, 0);
  lv_obj_center(made);
  return made;
}

/// Redraws only when the text changed.
static void setText(lv_obj_t* target, const char* text) {
  if (strcmp(lv_label_get_text(target), text) != 0) lv_label_set_text(target, text);
}

static void pulse(void*, int32_t value) { lv_obj_set_style_bg_opa(core, static_cast<lv_opa_t>(value), 0); }

static void orbBegin(lv_obj_t* screen, void (*onTap)()) {
  orb = circle(screen, kOrb);
  lv_obj_set_style_border_color(orb, lv_color_hex(0x22D3EE), 0);
  lv_obj_set_style_border_width(orb, 4, 0);
  lv_obj_add_flag(orb, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_add_event_cb(
      orb, [](lv_event_t* e) { reinterpret_cast<void (*)()>(lv_event_get_user_data(e))(); }, LV_EVENT_CLICKED,
      reinterpret_cast<void*>(onTap));

  core = circle(orb, kOrb - 40);
  lv_obj_set_style_bg_color(core, lv_color_hex(0x22D3EE), 0);
  lv_obj_remove_flag(core, LV_OBJ_FLAG_CLICKABLE);  // taps go to the orb
}

void homeBegin(void (*onTap)()) {
  lv_obj_t* screen = lv_screen_active();
  lv_obj_set_style_bg_color(screen, lv_color_black(), 0);
  lv_obj_remove_flag(screen, LV_OBJ_FLAG_SCROLLABLE);
  hasHead = headViewBegin(screen, onTap);  // first, so the text lies over her
  if (hasHead) {
    // She covers it all, and painting black under every picture took a quarter of the drawing time.
    lv_obj_set_style_bg_opa(screen, LV_OPA_TRANSP, 0);
  } else {
    orbBegin(screen, onTap);
  }

  timeLabel = label(&lv_font_montserrat_36, 0xFFFFFF, LV_ALIGN_TOP_LEFT, kEdge, kEdge);
  dateLabel = label(&lv_font_montserrat_20, 0x8FB8C4, LV_ALIGN_TOP_LEFT, kEdge, kEdge + 44);
  batteryLabel = label(&lv_font_montserrat_22, 0x8FB8C4, LV_ALIGN_TOP_RIGHT, -kEdge, kEdge + 8);
  captionLabel = label(&lv_font_montserrat_24, 0xC8F4FF, LV_ALIGN_BOTTOM_MID, 0, -kEdge - 16);

  homeSetOrb(OrbMood::Idle, "");
}

void homeUpdate(const std::string& time, const std::string& date, const std::string& battery) {
  setText(timeLabel, time.c_str());
  setText(dateLabel, date.c_str());
  setText(batteryLabel, battery.c_str());
}

bool homeHasHead() { return hasHead; }

void homeSetOrb(OrbMood mood, const char* caption) {
  setText(captionLabel, caption);
  if (hasHead) {
    headViewPose(mood == OrbMood::Listening ? HeadPose::Listening : HeadPose::Idle);
    return;
  }
  struct Look {
    int low, high, ms;
  };
  const Look look = mood == OrbMood::Idle        ? Look{60, 130, 2000}
                    : mood == OrbMood::Listening ? Look{200, 255, 900}
                                                 : Look{90, 255, 300};
  lv_anim_t anim;
  lv_anim_init(&anim);
  lv_anim_set_var(&anim, core);
  lv_anim_set_exec_cb(&anim, pulse);
  lv_anim_set_values(&anim, look.low, look.high);
  lv_anim_set_duration(&anim, look.ms);
  lv_anim_set_playback_duration(&anim, look.ms);
  lv_anim_set_repeat_count(&anim, LV_ANIM_REPEAT_INFINITE);
  lv_anim_start(&anim);  // replaces the running one
}

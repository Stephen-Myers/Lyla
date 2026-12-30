#include "quick_panel.h"

#include <lvgl.h>

#include <algorithm>
#include <cstring>

static constexpr int kSteps = 5, kStep = 20;
static constexpr uint32_t kOn = 0x22D3EE, kOffColor = 0x26343B, kButton = 0x1B262C;

static lv_obj_t *panel, *bars[kSteps], *muteButton, *muteLabel, *linkLabel;
static QuickSettings settings;
static void (*changed)(QuickSettings);
static void (*closed)();

static void refresh() {
  for (int i = 0; i < kSteps; i++) {
    const bool lit = !settings.muted && settings.volume >= (i + 1) * kStep;
    lv_obj_set_style_bg_color(bars[i], lv_color_hex(lit ? kOn : kOffColor), 0);
  }
  lv_label_set_text(muteLabel, settings.muted ? LV_SYMBOL_MUTE "  Voice is off" : LV_SYMBOL_VOLUME_MAX "  Voice is on");
  lv_obj_set_style_bg_color(muteButton, lv_color_hex(settings.muted ? 0x7F1D1D : kButton), 0);
}

static lv_obj_t* button(const char* text, int width, int x, int y, lv_event_cb_t onTap, void* data) {
  lv_obj_t* made = lv_button_create(panel);
  lv_obj_set_size(made, width, 72);
  lv_obj_align(made, LV_ALIGN_TOP_MID, x, y);
  lv_obj_set_style_radius(made, 36, 0);
  lv_obj_set_style_bg_color(made, lv_color_hex(kButton), 0);
  lv_obj_set_style_shadow_width(made, 0, 0);
  lv_obj_t* label = lv_label_create(made);
  lv_label_set_text(label, text);
  lv_obj_set_style_text_font(label, &lv_font_montserrat_24, 0);
  lv_obj_center(label);
  lv_obj_add_event_cb(made, onTap, LV_EVENT_CLICKED, data);
  return made;
}

/// Turning the volume up or down also ends the mute.
static void step(lv_event_t* e) {
  const int by = lv_event_get_user_data(e) ? kStep : -kStep;
  settings.volume = std::clamp(settings.volume + (settings.muted ? 0 : by), kStep, kSteps * kStep);
  settings.muted = false;
  refresh();
  changed(settings);
}

void quickBegin(void (*onChange)(QuickSettings), void (*onClose)()) {
  changed = onChange;
  closed = onClose;
  panel = lv_obj_create(lv_layer_top());
  lv_obj_remove_style_all(panel);
  lv_obj_set_size(panel, LV_PCT(100), LV_PCT(100));
  lv_obj_set_style_bg_color(panel, lv_color_black(), 0);
  lv_obj_set_style_bg_opa(panel, LV_OPA_COVER, 0);
  lv_obj_add_flag(panel, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_remove_flag(panel, LV_OBJ_FLAG_GESTURE_BUBBLE);
  lv_obj_add_event_cb(
      panel,
      [](lv_event_t*) {
        if (lv_indev_get_gesture_dir(lv_indev_active()) != LV_DIR_TOP) return;
        lv_indev_wait_release(lv_indev_active());
        quickClose();
      },
      LV_EVENT_GESTURE, nullptr);

  button(LV_SYMBOL_MINUS, 72, -140, 90, step, nullptr);
  button(LV_SYMBOL_PLUS, 72, 140, 90, step, panel);
  for (int i = 0; i < kSteps; i++) {
    bars[i] = lv_obj_create(panel);
    lv_obj_remove_style_all(bars[i]);
    const int height = 24 + i * 10;
    lv_obj_set_size(bars[i], 24, height);
    lv_obj_align(bars[i], LV_ALIGN_TOP_MID, (i - 2) * 36, 90 + 68 - height);
    lv_obj_set_style_radius(bars[i], 8, 0);
    lv_obj_set_style_bg_opa(bars[i], LV_OPA_COVER, 0);
  }
  muteButton = button("", 340, 0, 190,
                      [](lv_event_t*) {
                        settings.muted = !settings.muted;
                        refresh();
                        changed(settings);
                      },
                      nullptr);
  muteLabel = lv_obj_get_child(muteButton, 0);

  linkLabel = lv_label_create(panel);
  lv_obj_set_width(linkLabel, 340);
  lv_label_set_text(linkLabel, "");
  lv_obj_set_style_text_font(linkLabel, &lv_font_montserrat_20, 0);
  lv_obj_set_style_text_color(linkLabel, lv_color_hex(0x8FB8C4), 0);
  lv_obj_set_style_text_align(linkLabel, LV_TEXT_ALIGN_CENTER, 0);
  lv_obj_align(linkLabel, LV_ALIGN_TOP_MID, 0, 290);

  button("Close", 160, 0, 390, [](lv_event_t*) { quickClose(); }, nullptr);
  lv_obj_add_flag(panel, LV_OBJ_FLAG_HIDDEN);
}

void quickOpen(QuickSettings now) {
  settings = now;
  refresh();
  lv_obj_remove_flag(panel, LV_OBJ_FLAG_HIDDEN);
}

bool quickIsOpen() { return !lv_obj_has_flag(panel, LV_OBJ_FLAG_HIDDEN); }

void quickClose() {
  if (!quickIsOpen()) return;
  lv_obj_add_flag(panel, LV_OBJ_FLAG_HIDDEN);
  closed();
}

void quickLink(const std::string& text) {
  if (text != lv_label_get_text(linkLabel)) lv_label_set_text(linkLabel, text.c_str());
}

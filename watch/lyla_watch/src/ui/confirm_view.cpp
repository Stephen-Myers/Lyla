#include "confirm_view.h"

#include <lvgl.h>

static constexpr uint32_t kTooSoonMs = 500;  // a finger that was already coming down answers nothing

static lv_obj_t *panel, *area, *message, *hint, *confirmButton;
static bool complete;  // the text is all there, on the screen or below it
static std::string shownId;
static uint32_t shownAt;
static void (*answer)(bool);

/// Offers Confirm once the end of the text has been on the screen.
static void offer() {
  const bool offered = complete && lv_obj_get_scroll_bottom(area) <= 0;
  if (offered && lv_obj_has_flag(confirmButton, LV_OBJ_FLAG_HIDDEN)) shownAt = lv_tick_get();
  if (offered) lv_obj_remove_flag(confirmButton, LV_OBJ_FLAG_HIDDEN);
  lv_obj_set_flag(hint, LV_OBJ_FLAG_HIDDEN, !lv_obj_has_flag(confirmButton, LV_OBJ_FLAG_HIDDEN));
}

static lv_obj_t* button(const char* text, uint32_t color, lv_align_t align, bool accepts) {
  lv_obj_t* made = lv_button_create(panel);
  lv_obj_set_size(made, 160, 76);
  lv_obj_align(made, align, align == LV_ALIGN_BOTTOM_LEFT ? 30 : -30, -44);
  lv_obj_set_style_radius(made, 38, 0);
  lv_obj_set_style_bg_color(made, lv_color_hex(color), 0);
  lv_obj_set_style_shadow_width(made, 0, 0);
  lv_obj_t* label = lv_label_create(made);
  lv_label_set_text(label, text);
  lv_obj_set_style_text_font(label, &lv_font_montserrat_24, 0);
  lv_obj_center(label);
  lv_obj_add_event_cb(
      made,
      [](lv_event_t* e) {
        if (lv_tick_elaps(shownAt) >= kTooSoonMs) answer(lv_event_get_user_data(e) != nullptr);
      },
      LV_EVENT_CLICKED, accepts ? panel : nullptr);
  return made;
}

void confirmBegin(void (*onAnswer)(bool)) {
  answer = onAnswer;
  panel = lv_obj_create(lv_layer_top());
  lv_obj_remove_style_all(panel);
  lv_obj_set_size(panel, LV_PCT(100), LV_PCT(100));
  lv_obj_set_style_bg_color(panel, lv_color_black(), 0);
  lv_obj_set_style_bg_opa(panel, LV_OPA_COVER, 0);
  lv_obj_add_flag(panel, LV_OBJ_FLAG_CLICKABLE);  // so that taps beside the buttons do nothing

  area = lv_obj_create(panel);
  lv_obj_remove_style_all(area);
  lv_obj_set_size(area, 350, 270);
  lv_obj_align(area, LV_ALIGN_TOP_MID, 0, 60);
  lv_obj_set_scroll_dir(area, LV_DIR_VER);
  lv_obj_add_event_cb(area, [](lv_event_t*) { offer(); }, LV_EVENT_SCROLL, nullptr);
  message = lv_label_create(area);
  lv_obj_set_width(message, LV_PCT(100));
  lv_obj_set_style_text_font(message, &lv_font_montserrat_24, 0);
  lv_obj_set_style_text_color(message, lv_color_white(), 0);

  hint = lv_label_create(panel);
  lv_obj_set_style_text_font(hint, &lv_font_montserrat_20, 0);
  lv_obj_set_style_text_color(hint, lv_color_hex(0x8FB8C4), 0);
  lv_obj_align(hint, LV_ALIGN_BOTTOM_RIGHT, -36, -56);

  button("Decline", 0x3A4750, LV_ALIGN_BOTTOM_LEFT, false);
  confirmButton = button("Confirm", 0x0E7490, LV_ALIGN_BOTTOM_RIGHT, true);
  lv_obj_add_flag(panel, LV_OBJ_FLAG_HIDDEN);
}

bool confirmOffered() { return !shownId.empty() && !lv_obj_has_flag(confirmButton, LV_OBJ_FLAG_HIDDEN); }

void confirmShow(const std::string& id, const std::string& text, bool whole) {
  if (id == shownId) return;
  shownId = id;
  if (id.empty()) {
    lv_obj_add_flag(panel, LV_OBJ_FLAG_HIDDEN);
    return;
  }
  shownAt = lv_tick_get();
  complete = false;  // until it is measured: scrolling back up calls offer()
  lv_label_set_text(message, text.c_str());
  lv_label_set_text(hint, whole ? "Scroll down\nto confirm" : "Answer this\none on your PC");
  lv_obj_add_flag(confirmButton, LV_OBJ_FLAG_HIDDEN);
  lv_obj_remove_flag(panel, LV_OBJ_FLAG_HIDDEN);
  lv_obj_scroll_to_y(area, 0, LV_ANIM_OFF);
  lv_obj_update_layout(area);
  complete = whole;
  offer();
}

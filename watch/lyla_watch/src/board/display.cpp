#include "display.h"

#include <Arduino_GFX_Library.h>
#include <esp_heap_caps.h>
#include <lvgl.h>

#include "pins.h"

static Arduino_DataBus* bus =
    new Arduino_ESP32QSPI(PIN_LCD_CS, PIN_LCD_CLK, PIN_LCD_D0, PIN_LCD_D1, PIN_LCD_D2, PIN_LCD_D3);
// The visible columns start 22 into the panel's memory.
static Arduino_CO5300* panel =
    new Arduino_CO5300(bus, PIN_LCD_RESET, 0, SCREEN_W, SCREEN_H, 22, 0, 0, 0);

static void flush(lv_display_t* display, const lv_area_t* area, uint8_t* pixels) {
  // The panel wants the high byte first. Swapping here is much faster than letting Arduino_GFX do it.
  const int width = lv_area_get_width(area), height = lv_area_get_height(area);
  lv_draw_sw_rgb565_swap(pixels, width * height);
  panel->draw16bitBeRGBBitmap(area->x1, area->y1, reinterpret_cast<uint16_t*>(pixels), width, height);
  lv_display_flush_ready(display);
}

/// The panel only accepts areas that start on an even pixel and end on an odd one.
static void roundArea(lv_event_t* event) {
  auto* area = static_cast<lv_area_t*>(lv_event_get_param(event));
  area->x1 &= ~1;
  area->y1 &= ~1;
  area->x2 |= 1;
  area->y2 |= 1;
}

bool displayBegin() {
  if (!panel->begin()) return false;
  panel->fillScreen(RGB565_BLACK);

  lv_init();
  lv_tick_set_cb([]() -> uint32_t { return millis(); });

  // One buffer is enough, because flush() waits for the screen. Internal memory is what Wi-Fi needs most.
  constexpr size_t kBytes = SCREEN_W * 24 * 2;
  void* buffer = heap_caps_malloc(kBytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
  if (!buffer) return false;

  lv_display_t* display = lv_display_create(SCREEN_W, SCREEN_H);
  lv_display_set_flush_cb(display, flush);
  lv_display_set_buffers(display, buffer, nullptr, kBytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
  lv_display_add_event_cb(display, roundArea, LV_EVENT_INVALIDATE_AREA, nullptr);
  return true;
}

void displaySetOn(bool on) {
  if (on) {
    panel->displayOn();
  } else {
    panel->displayOff();
  }
}

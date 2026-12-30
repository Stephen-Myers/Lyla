#include "head_view.h"

#include <Arduino.h>
#include <esp_heap_caps.h>

#include <algorithm>
#include <atomic>
#include <cstring>

#include "../board/head_store.h"

// A task on core 0 unpacks the next picture into the buffer that isn't shown. The main loop then swaps
// the two and has LVGL redraw only the strips that changed: redrawing everything is too slow.
static constexpr int kStripRows = 24;  // LVGL gives up at 32 areas and redraws the whole screen
static constexpr int kStrips = (SCREEN_H + kStripRows - 1) / kStripRows;
struct Strip {
  int left, right;  // nothing changed if right < left
};

static HeadPack pack;
static lv_obj_t* image = nullptr;
static uint16_t* buffers[2];
static lv_image_dsc_t picture;
static Strip strips[kStrips];            // written by the task before it hands a buffer over
static QueueHandle_t finished, unused;   // buffer numbers, going from and to the task
static TaskHandle_t task;

static std::atomic<HeadPose> pose{HeadPose::Idle};
static std::atomic<HeadMood> mood{HeadMood::Neutral};
static std::atomic<int> mouth{0};
static std::atomic<bool> stopped{false}, resting{false};

// Main loop only.
static int shown = -1;
static uint32_t statsFrom = 0, statsCount = 0, lastShownAt = 0;
static int slowest = 0, widest = 0;

static bool draw(const HeadFrame& frame, uint16_t* to) {
  const PictureRef* base = pack.base(frame.body);
  if (!base || !headDraw(*base, to)) return false;
  for (const PictureRef* part : {pack.eyes(frame.body, frame.mood, frame.lid), pack.mouth(frame.body, frame.mood, frame.mouth)}) {
    if (part && !headDraw(*part, to)) return false;
  }
  return true;
}

static void findChanges(const uint16_t* before, const uint16_t* now) {
  for (int strip = 0; strip < kStrips; strip++) {
    int left = SCREEN_W, right = -1;
    const int end = std::min(SCREEN_H, (strip + 1) * kStripRows);
    for (int row = strip * kStripRows; row < end; row++) {
      const uint16_t* a = before + row * SCREEN_W;
      const uint16_t* b = now + row * SCREEN_W;
      if (memcmp(a, b, SCREEN_W * 2) == 0) continue;
      int from = 0, to = SCREEN_W - 1;
      while (a[from] == b[from]) from++;
      while (a[to] == b[to]) to--;
      left = std::min(left, from);
      right = std::max(right, to);
    }
    strips[strip] = {left, right};
  }
}

static bool same(const HeadFrame& a, const HeadFrame& b) {
  return a.body == b.body && a.mood == b.mood && a.lid == b.lid && a.mouth == b.mouth;
}

static void drawTask(void*) {
  HeadPlayer player(esp_random());
  HeadFrame last;
  bool any = false, failed = false;
  int buffer;
  for (;;) {
    xQueueReceive(unused, &buffer, portMAX_DELAY);
    for (bool done = false; !done;) {
      if (stopped) {
        resting = true;
        while (stopped) ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        resting = false;
        continue;  // it may have been stopped again meanwhile
      }
      player.pose(pose);
      player.mood(mood);
      const HeadFrame frame = player.at(millis(), mouth);
      if (any && same(frame, last)) {
        vTaskDelay(pdMS_TO_TICKS(4));
        continue;
      }
      last = frame;
      any = true;
      done = draw(frame, buffers[buffer]);
      if (!done && !failed) Serial.println("err head");
      failed |= !done;
    }
    findChanges(buffers[1 - buffer], buffers[buffer]);
    xQueueSend(finished, &buffer, portMAX_DELAY);
  }
}

bool headViewBegin(lv_obj_t* parent, void (*onTap)()) {
  if (!headStoreBegin(pack) || pack.bodies() != HeadPlayer::kBodies) return false;
  constexpr size_t kBytes = SCREEN_W * SCREEN_H * 2;
  for (auto& buffer : buffers) {
    buffer = static_cast<uint16_t*>(heap_caps_aligned_calloc(64, 1, kBytes, MALLOC_CAP_SPIRAM));
    if (!buffer) return false;
  }
  // Drawing the first one here also proves the pictures can be unpacked.
  if (!draw(HeadFrame(), buffers[0])) return false;
  finished = xQueueCreate(2, sizeof(int));
  unused = xQueueCreate(2, sizeof(int));
  if (!finished || !unused) return false;

  picture.header.magic = LV_IMAGE_HEADER_MAGIC;
  picture.header.cf = LV_COLOR_FORMAT_RGB565;
  picture.header.w = SCREEN_W;
  picture.header.h = SCREEN_H;
  picture.header.stride = SCREEN_W * 2;
  picture.data_size = kBytes;
  picture.data = reinterpret_cast<const uint8_t*>(buffers[0]);
  shown = 0;
  const int spare = 1;
  xQueueSend(unused, &spare, 0);
  // Below the sound's priority, so a picture never delays it.
  if (xTaskCreatePinnedToCore(drawTask, "head", 8192, nullptr, 2, &task, 0) != pdPASS) return false;

  image = lv_image_create(parent);
  lv_image_set_src(image, &picture);
  lv_obj_add_flag(image, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_add_event_cb(
      image, [](lv_event_t* e) { reinterpret_cast<void (*)()>(lv_event_get_user_data(e))(); }, LV_EVENT_CLICKED,
      reinterpret_cast<void*>(onTap));
  statsFrom = lastShownAt = millis();
  return true;
}

void headViewPose(HeadPose target) { pose = target; }
void headViewMood(HeadMood target) { mood = target; }
void headViewMouth(int shape) {
  mouth = shape;
  widest = std::max(widest, shape);
}

void headViewRun() {
  int next;
  if (!image || xQueueReceive(finished, &next, 0) != pdTRUE) return;
  // LVGL reads the picture where it lies, so it is enough to point it at the other buffer.
  picture.data = reinterpret_cast<const uint8_t*>(buffers[next]);
  for (int strip = 0; strip < kStrips; strip++) {
    if (strips[strip].right < strips[strip].left) continue;
    const lv_area_t area = {strips[strip].left, strip * kStripRows, strips[strip].right,
                            std::min(SCREEN_H, (strip + 1) * kStripRows) - 1};
    lv_obj_invalidate_area(image, &area);
  }
  xQueueSend(unused, &shown, 0);
  shown = next;

  const uint32_t now = millis();
  slowest = std::max(slowest, static_cast<int>(now - lastShownAt));
  lastShownAt = now;
  statsCount++;
}

void headViewSettle() {
  if (!image || stopped || mouth == 0) return;
  mouth = 0;
  const uint32_t from = millis();
  // One picture may already have been under way.
  for (int pictures = 0; pictures < 2 && millis() - from < 400;) {
    const uint32_t before = statsCount;
    headViewRun();
    if (statsCount != before) pictures++;
    delay(2);
  }
  lv_refr_now(nullptr);
}

void headViewPause(bool paused) {
  if (!image || paused == stopped) return;
  stopped = paused;
  if (paused) {
    // It is resting, or waiting for a buffer that only headViewRun gives back.
    while (!resting && uxQueueMessagesWaiting(finished) == 0) delay(1);
  } else {
    xTaskNotifyGive(task);
    statsFrom = lastShownAt = millis();
    statsCount = 0;
    slowest = widest = 0;
  }
}

HeadStats headViewStats() {
  if (!image) return {};
  const uint32_t now = millis();
  const HeadStats stats = {pack.bodies(), statsCount * 1000.0f / std::max<uint32_t>(1, now - statsFrom), slowest, widest};
  statsFrom = now;
  statsCount = 0;
  slowest = widest = 0;
  return stats;
}

#include "head_store.h"

#include <esp_heap_caps.h>
#include <esp_partition.h>
#include <miniz.h>

#include <algorithm>

static const esp_partition_t* part = nullptr;
static tinfl_decompressor* inflater = nullptr;
static uint8_t* packed = nullptr;    // a picture as stored
static uint16_t* loose = nullptr;    // one that is narrower than the screen, before it is put in place
static constexpr size_t kScreenBytes = SCREEN_W * SCREEN_H * 2;
static constexpr size_t kFlashCheckBytes = 4096;  // flash_check writes over the end of the partition

static bool readPack(HeadPack& pack) {
  uint8_t header[HeadPack::kHeaderBytes], tail[4];
  if (esp_partition_read(part, 0, header, sizeof header) != ESP_OK) return false;
  if (!pack.open(header, part->size - kFlashCheckBytes)) return false;
  if (pack.width() != SCREEN_W || pack.height() != SCREEN_H) return false;
  if (esp_partition_read(part, pack.totalBytes() - sizeof tail, tail, sizeof tail) != ESP_OK) return false;
  if (!pack.endsRight(tail)) return false;

  auto* table = static_cast<uint8_t*>(heap_caps_malloc(pack.tableBytes(), MALLOC_CAP_SPIRAM));
  if (!table) return false;
  const bool ok = esp_partition_read(part, HeadPack::kHeaderBytes, table, pack.tableBytes()) == ESP_OK &&
                  pack.readTable(table, pack.tableBytes());
  heap_caps_free(table);
  return ok;
}

bool headStoreBegin(HeadPack& pack) {
  part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, "head");
  if (!part || !readPack(pack)) return false;
  inflater = static_cast<tinfl_decompressor*>(heap_caps_malloc(sizeof *inflater, MALLOC_CAP_INTERNAL));
  packed = static_cast<uint8_t*>(heap_caps_malloc(pack.largestPicture(), MALLOC_CAP_SPIRAM));
  loose = static_cast<uint16_t*>(heap_caps_malloc(kScreenBytes, MALLOC_CAP_SPIRAM));
  return inflater && packed && loose;
}

bool headDraw(const PictureRef& picture, uint16_t* screen) {
  if (esp_partition_read(part, picture.offset, packed, picture.size) != ESP_OK) return false;
  const bool wide = picture.w == SCREEN_W;
  uint16_t* const place = screen + picture.y * SCREEN_W + picture.x;
  auto* const out = reinterpret_cast<uint8_t*>(wide ? place : loose);
  const size_t want = picture.w * picture.h * 2u;
  size_t taken = picture.size, made = want;
  tinfl_init(inflater);
  const tinfl_status status =
      tinfl_decompress(inflater, packed, &taken, out, out, &made, TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
  if (status != TINFL_STATUS_DONE || made != want) return false;
  if (!wide) {
    for (int row = 0; row < picture.h; row++) std::copy_n(loose + row * picture.w, picture.w, place + row * SCREEN_W);
  }
  return true;
}

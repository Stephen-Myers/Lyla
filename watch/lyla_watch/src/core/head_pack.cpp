#include "head_pack.h"

#include <algorithm>
#include <cstring>

static constexpr uint16_t kVersion = 1;
static constexpr size_t kRefBytes = 16;

static uint16_t get16(const uint8_t* at) { return static_cast<uint16_t>(at[0] | at[1] << 8); }
static uint32_t get32(const uint8_t* at) { return get16(at) | static_cast<uint32_t>(get16(at + 2)) << 16; }

uint32_t crc32(const uint8_t* bytes, size_t count) {
  uint32_t crc = 0xFFFFFFFF;
  for (size_t i = 0; i < count; i++) {
    crc ^= bytes[i];
    for (int bit = 0; bit < 8; bit++) crc = crc >> 1 ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return ~crc;
}

bool HeadPack::open(const uint8_t* header, size_t room) {
  *this = HeadPack();
  if (memcmp(header, "LYH1", 4) != 0 || get16(header + 4) != kVersion) return false;
  const uint32_t table = get32(header + 12), total = get32(header + 16);
  if (total > room || total < kHeaderBytes + 4 || table > total - kHeaderBytes - 4) return false;
  width_ = get16(header + 6);
  height_ = get16(header + 8);
  bodyCount_ = get16(header + 10);
  tableBytes_ = table;
  totalBytes_ = total;
  crc_ = get32(header + 20);
  return bodyCount_ > 0;
}

bool HeadPack::readTable(const uint8_t* table, size_t bytes) {
  rows_.clear();
  refs_.clear();
  if (!bytes || bytes != tableBytes_ || crc32(table, bytes) != crc_) return false;

  const auto refuse = [this] {
    rows_.clear();
    refs_.clear();
    return false;
  };
  const uint32_t firstPicture = kHeaderBytes + tableBytes_, end = totalBytes_ - 4;
  size_t at = 0;
  for (int body = 0; body < bodyCount_; body++) {
    if (bytes - at < 4) return refuse();
    const Row made = {static_cast<uint32_t>(refs_.size()), table[at], table[at + 1]};
    at += 4;
    const size_t count = 1u + made.eyes + made.mouths;
    if ((bytes - at) / kRefBytes < count) return refuse();
    for (size_t i = 0; i < count; i++, at += kRefBytes) {
      const uint8_t* from = table + at;
      const PictureRef ref = {get32(from),       get32(from + 4),  get16(from + 8),
                              get16(from + 10), get16(from + 12), get16(from + 14)};
      const bool inside = ref.w && ref.h && ref.x + ref.w <= width_ && ref.y + ref.h <= height_;
      const bool stored = ref.offset >= firstPicture && ref.offset <= end && ref.size <= end - ref.offset;
      const bool whole = i > 0 || (ref.w == width_ && ref.h == height_);  // a body's first picture fills the screen
      if (!inside || !stored || !whole) return refuse();
      refs_.push_back(ref);
      largest_ = std::max(largest_, ref.size);
    }
    rows_.push_back(made);
  }
  return at == bytes || refuse();
}

bool HeadPack::endsRight(const uint8_t* tail) const { return totalBytes_ && get32(tail) == totalBytes_; }

const HeadPack::Row* HeadPack::row(int body) const {
  return body >= 0 && body < bodies() ? &rows_[body] : nullptr;
}

const PictureRef* HeadPack::base(int body) const {
  const Row* r = row(body);
  return r ? &refs_[r->first] : nullptr;
}

const PictureRef* HeadPack::eyes(int body, int mood, int lid) const {
  const Row* r = row(body);
  if (!r || mood < 0 || mood >= kMoods || lid < 0 || lid >= kLids) return nullptr;
  int index = mood * kLids + lid;
  if (index >= r->eyes) index = lid;
  return index < r->eyes ? &refs_[r->first + 1 + index] : nullptr;
}

const PictureRef* HeadPack::mouth(int body, int mood, int shape) const {
  const Row* r = row(body);
  if (!r || mood < 0 || mood >= kMoods || shape < 0 || shape >= kMouths) return nullptr;
  int index = mood * kMouths + shape;
  if (index >= r->mouths) index = shape;
  return index < r->mouths ? &refs_[r->first + 1 + r->eyes + index] : nullptr;
}

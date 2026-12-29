#pragma once
#include <cstddef>
#include <cstdint>
#include <vector>

/// One stored picture: where it is in the pack, and where it goes on the screen.
struct PictureRef {
  uint32_t offset, size;
  uint16_t x, y, w, h;
};

/// The list of pictures in an image pack, made by `npm run watch:head`. Its layout is in
/// shared/watchHead.ts; keep the two in step.
class HeadPack {
 public:
  static constexpr size_t kHeaderBytes = 32;
  static constexpr int kMoods = 6, kLids = 3, kMouths = 4;

  /// `header` is the pack's first kHeaderBytes. False if this program can't play it.
  bool open(const uint8_t* header, size_t room);
  /// The table follows the header. False if it is damaged; the pack is then empty.
  bool readTable(const uint8_t* table, size_t bytes);
  /// `tail` is the last 4 of totalBytes(). False if the pack was only partly copied.
  bool endsRight(const uint8_t* tail) const;

  uint32_t tableBytes() const { return tableBytes_; }
  uint32_t totalBytes() const { return totalBytes_; }
  /// The most bytes any one picture takes in the pack.
  uint32_t largestPicture() const { return largest_; }
  int width() const { return width_; }
  int height() const { return height_; }
  int bodies() const { return static_cast<int>(rows_.size()); }

  // Each gives nullptr when there is no such picture.
  const PictureRef* base(int body) const;
  /// Neutral if this body doesn't have that mood.
  const PictureRef* eyes(int body, int mood, int lid) const;
  const PictureRef* mouth(int body, int mood, int shape) const;

 private:
  struct Row {
    uint32_t first;
    uint8_t eyes, mouths;
  };
  const Row* row(int body) const;

  uint32_t tableBytes_ = 0, totalBytes_ = 0, crc_ = 0, largest_ = 0;
  int width_ = 0, height_ = 0, bodyCount_ = 0;
  std::vector<Row> rows_;
  std::vector<PictureRef> refs_;
};

/// The usual CRC-32, as in zip files.
uint32_t crc32(const uint8_t* bytes, size_t count);

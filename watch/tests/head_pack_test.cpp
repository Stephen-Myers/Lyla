#include "head_pack.h"

#include <algorithm>
#include <cstdio>
#include <vector>

#include "check.h"

static constexpr size_t kRoom = 0x15EF000;

static std::vector<uint8_t> load() {
  std::vector<uint8_t> bytes;
  if (FILE* file = std::fopen(FIXTURES "/tiny.lyh", "rb")) {
    for (int c; (c = std::fgetc(file)) != EOF;) bytes.push_back(static_cast<uint8_t>(c));
    std::fclose(file);
  }
  return bytes;
}

static void put32(std::vector<uint8_t>& bytes, size_t at, uint32_t value) {
  for (int i = 0; i < 4; i++) bytes[at + i] = static_cast<uint8_t>(value >> (8 * i));
}

/// Opens it the way the watch does: the header, then the table.
static bool opens(HeadPack& pack, const std::vector<uint8_t>& bytes, size_t room = kRoom) {
  return pack.open(bytes.data(), room) && pack.readTable(bytes.data() + HeadPack::kHeaderBytes, pack.tableBytes());
}

/// The same, after changing 2 bytes of the table and making its checksum right again.
static bool opensWith(std::vector<uint8_t> bytes, size_t at, uint16_t value) {
  bytes[at] = static_cast<uint8_t>(value);
  bytes[at + 1] = static_cast<uint8_t>(value >> 8);
  HeadPack pack;
  pack.open(bytes.data(), kRoom);
  put32(bytes, 20, crc32(bytes.data() + HeadPack::kHeaderBytes, pack.tableBytes()));
  return opens(pack, bytes);
}

int main() {
  const std::vector<uint8_t> good = load();
  CHECK(good.size() > 800);
  if (good.size() <= 800) return 1;
  constexpr size_t kFirstRef = HeadPack::kHeaderBytes + 4;

  HeadPack pack;
  CHECK(pack.bodies() == 0 && pack.base(0) == nullptr);
  CHECK(opens(pack, good));
  CHECK(pack.bodies() == 2 && pack.width() == 8 && pack.height() == 6);
  CHECK(pack.totalBytes() == good.size());
  size_t largest = 0;
  for (int body = 0; body < 2; body++) {
    largest = std::max<size_t>(largest, pack.base(body)->size);
    for (int lid = 0; lid < 3; lid++) largest = std::max<size_t>(largest, pack.eyes(body, 0, lid)->size);
  }
  CHECK(pack.largestPicture() >= largest && pack.largestPicture() < 200);
  CHECK(pack.base(1)->w == 8 && pack.base(1)->h == 6);
  CHECK(pack.eyes(0, 5, 2)->w == 4 && pack.eyes(0, 5, 2)->offset != pack.eyes(0, 0, 2)->offset);
  CHECK(pack.mouth(0, 5, 3)->w == 2 && pack.mouth(0, 5, 3)->y == 4);
  // The second body has only the neutral lids, and no mouths.
  CHECK(pack.eyes(1, 3, 2) == pack.eyes(1, 0, 2) && pack.eyes(1, 0, 2)->w == 5);
  CHECK(pack.mouth(1, 0, 0) == nullptr);
  // Out of range.
  CHECK(pack.base(2) == nullptr && pack.base(-1) == nullptr);
  CHECK(pack.eyes(0, 6, 0) == nullptr && pack.eyes(0, 0, 3) == nullptr && pack.eyes(2, 0, 0) == nullptr);
  CHECK(pack.mouth(0, 0, 4) == nullptr && pack.mouth(0, -1, 0) == nullptr);

  // The last 4 bytes tell a whole copy from one that was cut short.
  CHECK(pack.endsRight(good.data() + good.size() - 4));
  const uint8_t erased[4] = {0xFF, 0xFF, 0xFF, 0xFF};
  CHECK(!pack.endsRight(erased));

  // Not a pack, another version, too big for the flash area, or damaged.
  std::vector<uint8_t> bad = good;
  bad[0] = 'X';
  CHECK(!opens(pack, bad));
  CHECK(pack.bodies() == 0);  // the earlier pack is forgotten
  CHECK(!opens(pack, std::vector<uint8_t>(64, 0xFF)));
  bad = good;
  bad[4] = 2;
  CHECK(!opens(pack, bad));
  CHECK(!opens(pack, good, good.size() - 1));
  bad = good;
  bad[kFirstRef + 9] ^= 1;
  CHECK(!opens(pack, bad));
  bad = good;
  put32(bad, 12, 0xFFFFFFF0);  // a table bigger than the pack
  CHECK(!opens(pack, bad));
  bad = good;
  bad[10] = 3;  // one body more than the table holds
  CHECK(!opens(pack, bad));

  // The checksum is right but the contents make no sense.
  CHECK(opensWith(good, kFirstRef + 8, 0));
  CHECK(!opensWith(good, kFirstRef + 8, 1));       // sticks out on the right
  CHECK(!opensWith(good, kFirstRef + 14, 7));      // sticks out at the bottom
  CHECK(!opensWith(good, kFirstRef + 12, 0));      // no width
  CHECK(!opensWith(good, kFirstRef + 6, 0x0100));  // runs past the end
  CHECK(!opensWith(good, kFirstRef, 3));           // starts inside the header
  return failures != 0;
}

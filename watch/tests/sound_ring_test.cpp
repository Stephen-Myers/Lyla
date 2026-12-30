#include "sound_ring.h"

#include <vector>

#include "check.h"

int main() {
  int16_t storage[8];
  SoundRing ring(storage, 8);
  const std::vector<int16_t> in = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10};
  int16_t out[10] = {};
  CHECK(ring.read(out, 4) == 0 && ring.held() == 0);
  CHECK(ring.write(in.data(), 5) == 5 && ring.held() == 5);
  CHECK(ring.read(out, 3) == 3 && out[0] == 1 && out[2] == 3);
  // Over the end of the storage, and no more than fits.
  CHECK(ring.write(in.data() + 5, 5) == 5);
  CHECK(ring.held() == 7 && ring.write(in.data(), 5) == 1 && ring.write(in.data(), 5) == 0);
  CHECK(ring.read(out, 10) == 8 && out[0] == 4 && out[6] == 10 && out[7] == 1);
  CHECK(ring.held() == 0);
  ring.write(in.data(), 4);
  ring.clear();
  CHECK(ring.held() == 0 && ring.read(out, 1) == 0);
  // Many small steps never lose or repeat a sample.
  int16_t next = 0, expected = 0;
  bool right = true;
  for (int i = 0; i < 1000; i++) {
    int16_t three[3] = {next, int16_t(next + 1), int16_t(next + 2)};
    next = static_cast<int16_t>(next + static_cast<int16_t>(ring.write(three, 3)));
    const size_t got = ring.read(out, 2);
    for (size_t n = 0; n < got; n++) right = right && out[n] == expected++;
  }
  CHECK(right && expected > 1900);
  return failures ? 1 : 0;
}

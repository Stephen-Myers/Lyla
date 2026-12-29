#include "button.h"

#include "check.h"

/// Holds the button at one level from `from` to `to`, polling every 5 ms; counts the releases seen.
static int hold(Button& b, bool level, uint32_t from, uint32_t to) {
  int releases = 0;
  for (uint32_t t = from; t < to; t += 5) releases += b.update(level, t);
  return releases;
}

int main() {
  {
    Button b;
    CHECK(hold(b, false, 0, 100) == 0);
    CHECK(hold(b, true, 100, 200) == 0);
    CHECK(hold(b, false, 200, 400) == 1);
  }
  {
    Button b;  // bounce
    CHECK(hold(b, false, 0, 100) == 0);
    CHECK(hold(b, true, 100, 120) == 0);
    CHECK(hold(b, false, 120, 400) == 0);
  }
  {
    Button b;  // held to power off
    CHECK(hold(b, false, 0, 100) == 0);
    CHECK(hold(b, true, 100, 1700) == 0);
    CHECK(hold(b, false, 1700, 2000) == 0);
    CHECK(hold(b, true, 2000, 2100) == 0);
    CHECK(hold(b, false, 2100, 2300) == 1);
  }
  {
    Button b;  // still down until the release has been counted, so nobody mistakes it for a new press
    CHECK(!b.down());
    b.update(true, 100);
    CHECK(b.down());
    hold(b, true, 105, 200);
    b.update(false, 200);
    CHECK(b.down());
    CHECK(hold(b, false, 205, 300) == 1);
    CHECK(!b.down());
  }
  return failures != 0;
}

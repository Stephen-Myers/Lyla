#include "touch_gate.h"

#include "check.h"

int main() {
  TouchGate g;
  CHECK(!g.pass(false));
  CHECK(g.pass(true));
  CHECK(g.pass(true));

  g.close();  // the screen went off with a finger down
  CHECK(!g.pass(true));
  CHECK(!g.pass(true));
  CHECK(!g.pass(false));  // lifted
  CHECK(g.pass(true));    // a new touch counts
  return failures != 0;
}

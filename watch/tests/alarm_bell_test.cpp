#include "alarm_bell.h"

#include "check.h"

using Action = AlarmBell::Action;

static void silent_until_fired() {
  AlarmBell b;
  CHECK(b.next(true, 0) == Action::None);
}

static void rings_until_told_it_rang() {
  AlarmBell b;
  b.fired(1000);
  CHECK(b.next(true, 1000) == Action::Ring);
  CHECK(b.next(true, 1005) == Action::Ring);  // the first try failed
  b.rang();
  CHECK(b.next(true, 1010) == Action::None);
}

static void interrupts_other_sound() {
  AlarmBell b;
  b.fired(1000);
  CHECK(b.next(false, 1000) == Action::StopSound);
  CHECK(b.next(true, 1005) == Action::Ring);
}

static void gives_up_when_the_speaker_never_works() {
  const uint32_t start = 0xFFFFFF00u;  // the counter wraps meanwhile
  AlarmBell b;
  b.fired(start);
  CHECK(b.next(true, start + 100u) == Action::Ring);
  CHECK(b.next(true, start + 9999u) == Action::Ring);
  CHECK(b.next(true, start + 10000u) == Action::None);
  CHECK(b.next(true, start + 10001u) == Action::None);
}

int main() {
  silent_until_fired();
  rings_until_told_it_rang();
  interrupts_other_sound();
  gives_up_when_the_speaker_never_works();
  return failures != 0;
}

#include "clock_text.h"

#include "check.h"

int main() {
  WallTime t{2026, 12, 27, 9, 5, 0};
  CHECK(timeText(t, true) == "9:05 AM");
  CHECK(timeText({2026, 12, 27, 0, 0, 0}, true) == "12:00 AM");
  CHECK(timeText({2026, 12, 27, 11, 59, 0}, true) == "11:59 AM");
  CHECK(timeText({2026, 12, 27, 12, 0, 0}, true) == "12:00 PM");
  CHECK(timeText({2026, 12, 27, 13, 7, 0}, true) == "1:07 PM");
  CHECK(timeText({2026, 12, 27, 23, 59, 0}, true) == "11:59 PM");
  CHECK(timeText(t, false) == "--:--");
  CHECK(dateText(t, true) == "Sun 27 Dec");
  CHECK(dateText({2028, 2, 29, 0, 0, 0}, true) == "Tue 29 Feb");
  CHECK(dateText(t, false) == "");

  CHECK(batteryText(true, 84, false) == "84%");
  CHECK(batteryText(true, 84, true) == "84%+");
  CHECK(batteryText(true, 101, false) == "100%");
  CHECK(batteryText(true, -1, false) == "--%");
  CHECK(batteryText(false, -1, false) == "USB");

  WallTime p{};
  CHECK(parseWallTime("2028-02-29T23:59:58", p) && p.year == 2028 && p.month == 2 && p.day == 29 &&
        p.hour == 23 && p.minute == 59 && p.second == 58);
  for (auto bad : {"", "2026-12-27", "2026-02-29T10:00:00", "2026-13-01T00:00:00", "2026-12-27T24:00:00",
                   "2026-12-27T10:00:00x", "2026-12-27T10:-1:00", "1999-01-01T00:00:00"}) {
    CHECK(!parseWallTime(bad, p));
  }
  CHECK(p.year == 2028);  // a bad value leaves the old one alone

  WallTime n = addSeconds({2026, 12, 31, 23, 59, 30}, 60);
  CHECK(n.year == 2027 && n.month == 1 && n.day == 1 && n.hour == 0 && n.minute == 0 && n.second == 30);
  n = addSeconds({2028, 2, 28, 12, 0, 0}, 86400);
  CHECK(n.month == 2 && n.day == 29 && n.hour == 12);
  return failures != 0;
}

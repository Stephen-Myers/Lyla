#include "clock_text.h"

#include <algorithm>
#include <cstdio>

static int daysInMonth(int year, int month) {
  static const int days[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  const bool leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
  return month == 2 && leap ? 29 : days[month - 1];
}

/// 0 = Sunday (Sakamoto's method).
static int weekday(int year, int month, int day) {
  static const int offsets[] = {0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4};
  if (month < 3) year--;
  return (year + year / 4 - year / 100 + year / 400 + offsets[month - 1] + day) % 7;
}

std::string timeText(const WallTime& t, bool valid) {
  if (!valid) return "--:--";
  char text[32];
  std::snprintf(text, sizeof text, "%d:%02d %s", t.hour % 12 ? t.hour % 12 : 12, t.minute, t.hour < 12 ? "AM" : "PM");
  return text;
}

std::string dateText(const WallTime& t, bool valid) {
  if (!valid || t.month < 1 || t.month > 12) return "";
  static const char* const days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
  static const char* const months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                       "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  char text[32];
  std::snprintf(text, sizeof text, "%s %d %s", days[weekday(t.year, t.month, t.day)], t.day, months[t.month - 1]);
  return text;
}

std::string batteryText(bool present, int percent, bool charging) {
  if (!present) return "USB";
  if (percent < 0) return "--%";
  return std::to_string(std::min(percent, 100)) + (charging ? "%+" : "%");
}

bool parseWallTime(const std::string& text, WallTime& out) {
  static const char shape[] = "dddd-dd-ddTdd:dd:dd";
  if (text.size() != sizeof shape - 1) return false;
  for (size_t i = 0; i < text.size(); i++) {
    const bool digit = text[i] >= '0' && text[i] <= '9';
    if (shape[i] == 'd' ? !digit : text[i] != shape[i]) return false;
  }
  auto number = [&](size_t at, size_t length) { return std::stoi(text.substr(at, length)); };
  const WallTime t{number(0, 4), number(5, 2), number(8, 2), number(11, 2), number(14, 2), number(17, 2)};
  if (t.year < 2025 || t.year > 2099 || t.month < 1 || t.month > 12) return false;
  if (t.day < 1 || t.day > daysInMonth(t.year, t.month)) return false;
  if (t.hour > 23 || t.minute > 59 || t.second > 59) return false;
  out = t;
  return true;
}

WallTime addSeconds(const WallTime& t, int seconds) {
  WallTime r = t;
  const int total = t.hour * 3600 + t.minute * 60 + t.second + seconds;
  r.hour = total / 3600 % 24;
  r.minute = total / 60 % 60;
  r.second = total % 60;
  for (int days = total / 86400; days > 0; days--) {
    if (++r.day <= daysInMonth(r.year, r.month)) continue;
    r.day = 1;
    if (++r.month > 12) {
      r.month = 1;
      r.year++;
    }
  }
  return r;
}

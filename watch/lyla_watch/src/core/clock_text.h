#pragma once
#include <string>

struct WallTime {
  int year, month, day, hour, minute, second;
};

/// "9:05 AM", or "--:--" when the clock isn't set.
std::string timeText(const WallTime& t, bool valid);
/// "Sun 27 Dec", or nothing when the clock isn't set.
std::string dateText(const WallTime& t, bool valid);
/// "84%", "84%+" while charging, "--%" when unknown, "USB" with no battery.
std::string batteryText(bool present, int percent, bool charging);

/// Reads YYYY-MM-DDTHH:MM:SS, years 2025 to 2099. Leaves `out` alone when it isn't one.
bool parseWallTime(const std::string& text, WallTime& out);
/// `seconds` is 0 to 86400.
WallTime addSeconds(const WallTime& t, int seconds);

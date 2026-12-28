#include "rtc.h"

#include <SensorPCF85063.hpp>
#include <Wire.h>

#include "pins.h"

static SensorPCF85063 chip;
static bool ready = false;
static constexpr uint8_t kAnyWeekday = 0xFF;  // the library keeps its PCF85063_NO_ALARM private

bool rtcBegin() {
  ready = chip.begin(Wire, PIN_SDA, PIN_SCL);
  if (ready && !chip.isRunning()) chip.start();
  return ready;
}

bool rtcRead(WallTime& out) {
  if (!ready || !chip.isClockIntegrityGuaranteed()) return false;
  RTC_DateTime now = chip.getDateTime();
  // The chip starts counting from 2000 when it has never been set.
  if (now.getYear() < 2025) return false;
  out = {now.getYear(), now.getMonth(), now.getDay(), now.getHour(), now.getMinute(), now.getSecond()};
  return true;
}

bool rtcSet(const WallTime& t) {
  if (!ready) return false;
  chip.setDateTime(RTC_DateTime(t.year, t.month, t.day, t.hour, t.minute, t.second));
  WallTime check;
  return rtcRead(check) && check.year == t.year && check.minute == t.minute;
}

bool rtcWakeAt(const WallTime& t) {
  if (!ready) return false;
  chip.resetAlarm();
  chip.setAlarm(t.hour, t.minute, t.second, t.day, kAnyWeekday);
  chip.enableAlarm();
  return true;
}

// Without a working clock chip the alarm could never be cleared, so it doesn't count.
bool rtcWakeActive() { return ready && digitalRead(PIN_RTC_INT) == LOW; }

void rtcClearWake() {
  if (!ready) return;
  chip.disableAlarm();
  chip.resetAlarm();
}

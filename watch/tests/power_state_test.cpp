#include "power_state.h"

#include "check.h"

static PowerInput idle(uint32_t t) { return {t, false, false, false, true}; }
static PowerInput touch(uint32_t t) { return {t, true, false, false, true}; }
static PowerInput release(uint32_t t) { return {t, false, true, false, true}; }
static PowerInput busy(uint32_t t) { return {t, false, false, true, true}; }
static PowerInput onBattery(PowerInput in) {
  in.usbPower = false;
  return in;
}

static void turns_off_after_15s() {
  PowerState s(0);
  CHECK(s.update(idle(14999)).screenOn);
  CHECK(!s.update(idle(15000)).screenOn);
}

static void touch_restarts_timeout() {
  PowerState s(0);
  s.update(touch(10000));
  CHECK(s.update(idle(24999)).screenOn);
  CHECK(!s.update(idle(25000)).screenOn);
}

static void busy_keeps_screen_on() {
  PowerState s(0);
  for (uint32_t t = 0; t <= 60000; t += 5000) CHECK(s.update(busy(t)).screenOn);
  CHECK(s.update(idle(74999)).screenOn);
  CHECK(!s.update(idle(75000)).screenOn);
}

static void button_toggles() {
  PowerState s(0);
  CHECK(!s.update(release(100)).screenOn);
  CHECK(s.update(release(200)).screenOn);
  CHECK(s.update(idle(15199)).screenOn);
}

static void button_wins_over_busy() {
  PowerState s(0);
  PowerInput in = onBattery(busy(100));
  in.buttonReleased = true;
  PowerDecision d = s.update(in);
  CHECK(!d.screenOn && !d.sleepNow);
  d = s.update(onBattery(busy(200)));
  CHECK(!d.screenOn && !d.sleepNow);
  CHECK(s.update(onBattery(idle(300))).sleepNow);
}

static void touch_does_not_wake() {
  PowerState s(0);
  s.update(idle(15000));
  CHECK(!s.update(touch(16000)).screenOn);
}

static void sleeps_only_on_battery() {
  PowerState s(0);
  CHECK(!s.update(onBattery(idle(14999))).sleepNow);
  CHECK(!s.update(idle(15000)).sleepNow);
  CHECK(s.update(onBattery(idle(15001))).sleepNow);
}

static void wake_press_is_not_a_second_press() {
  PowerState s(0);
  s.update(onBattery(idle(15000)));
  s.wokeUp(50000, true);
  CHECK(s.update(release(50100)).screenOn);
  CHECK(!s.update(release(51000)).screenOn);
}

static void alarm_wake_keeps_first_press() {
  PowerState s(0);
  s.update(onBattery(idle(15000)));
  s.wokeUp(50000, false);
  CHECK(s.update(idle(50050)).screenOn);
  CHECK(!s.update(release(50100)).screenOn);
}

static void wake_press_is_forgotten_after_2s() {
  PowerState s(0);
  s.update(onBattery(idle(15000)));
  s.wokeUp(50000, true);  // held so long that no release was reported
  CHECK(!s.update(release(52000)).screenOn);
}

static void wake_press_survives_counter_wrap() {
  const uint32_t woke = 0xFFFFFC00u;
  PowerState s(0);
  s.update(onBattery(idle(15000)));
  s.wokeUp(woke, true);
  CHECK(s.update(release(woke + 100u)).screenOn);
}

static void survives_counter_wrap() {
  const uint32_t start = 0xFFFFF000u;
  PowerState s(start);
  CHECK(s.update(idle(start + 100u)).screenOn);  // before the wrap, where adding first goes wrong
  CHECK(s.update(idle(start + 14999u)).screenOn);
  CHECK(!s.update(idle(start + 15000u)).screenOn);
}

int main() {
  turns_off_after_15s();
  touch_restarts_timeout();
  busy_keeps_screen_on();
  button_toggles();
  button_wins_over_busy();
  touch_does_not_wake();
  sleeps_only_on_battery();
  wake_press_is_not_a_second_press();
  alarm_wake_keeps_first_press();
  wake_press_is_forgotten_after_2s();
  wake_press_survives_counter_wrap();
  survives_counter_wrap();
  return failures != 0;
}

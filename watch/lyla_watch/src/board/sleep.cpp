#include "sleep.h"

#include <Arduino.h>
#include <driver/gpio.h>
#include <esp_sleep.h>
#include <hal/usb_serial_jtag_ll.h>

#include <algorithm>

#include "audio.h"
#include "battery.h"
#include "pins.h"
#include "rtc.h"
#include "touch.h"

// Kept through a restart, but random after power-on, so `check` marks it as ours.
static RTC_NOINIT_ATTR struct {
  uint32_t check, times, milliseconds, longest;
  int percentBefore, percentAfter, millivoltsBefore, millivoltsAfter;
  int every10Min[kSleepSamples];
  bool speakerOff;
} kept;
static constexpr uint32_t kCheck = 0x5EE9C10E;  // change it whenever `kept` changes shape

static constexpr uint64_t kUsbCheckUs = 3000000;

static WakeCause activePin() {
  if (rtcWakeActive()) return WakeCause::Clock;
  if (digitalRead(PIN_POWER_BUTTON) == HIGH) return WakeCause::Button;
  return WakeCause::Other;
}

/// Whether the PC sees a device on the cable at all.
static void setUsbVisible(bool visible) {
  const usb_serial_jtag_pull_override_vals_t none = {};
  if (visible) {
    usb_serial_jtag_ll_phy_disable_pull_override();
    USB_SERIAL_JTAG.conf0.dp_pullup = 1;
  } else {
    usb_serial_jtag_ll_phy_enable_pull_override(&none);
  }
}

WakeCause sleepNow() {
  WakeCause cause = activePin();
  if (cause != WakeCause::Other) return cause;

  touchSetAwake(false);
  const bool speakerOff = audioSetAwake(false);
  // A PC that meets a sleeping chip gives up on it, even after it wakes. So stay unseen until awake.
  setUsbVisible(false);

  // Light sleep, not deep sleep: deep sleep can't be woken by GPIO 39, the clock's alarm.
  const auto button = static_cast<gpio_num_t>(PIN_POWER_BUTTON);
  const auto clock = static_cast<gpio_num_t>(PIN_RTC_INT);
  gpio_wakeup_enable(button, GPIO_INTR_HIGH_LEVEL);
  // Already low here means a broken clock chip; waking on it would never let the watch sleep.
  if (digitalRead(PIN_RTC_INT) == HIGH) gpio_wakeup_enable(clock, GPIO_INTR_LOW_LEVEL);
  esp_sleep_enable_gpio_wakeup();
  if (kept.check != kCheck) kept = {kCheck};
  const BatteryInfo before = batteryRead();
  const uint32_t began = millis();
  // No pin reports USB power, so a timer wakes the chip for a moment to ask the power chip.
  esp_sleep_enable_timer_wakeup(kUsbCheckUs);
  int samples[kSleepSamples] = {};
  size_t sampleCount = 0;
  bool slept = false, onlyTimer, plugged = false;
  do {
    onlyTimer = false;
    if (esp_light_sleep_start() == ESP_OK) {
      slept = true;
      onlyTimer = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER;
    }
    cause = activePin();
    if (onlyTimer && cause == WakeCause::Other) {
      const BatteryInfo now = batteryRead();
      plugged = now.usbPower;
      if (!plugged && sampleCount < kSleepSamples && millis() - began >= (sampleCount + 1) * 600000) {
        samples[sampleCount++] = now.millivolts;
      }
    }
  } while (onlyTimer && cause == WakeCause::Other && !plugged);
  esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_TIMER);
  if (slept) {
    kept.times++;
    kept.speakerOff = speakerOff;
    const uint32_t length = millis() - began;
    kept.milliseconds += length;
    if (length > kept.longest) {
      const BatteryInfo after = batteryRead();
      kept.longest = length;
      kept.percentBefore = before.percent;
      kept.percentAfter = after.percent;
      kept.millivoltsBefore = before.millivolts;
      kept.millivoltsAfter = after.millivolts;
      std::copy_n(samples, kSleepSamples, kept.every10Min);
    }
  }
  gpio_wakeup_disable(button);
  gpio_wakeup_disable(clock);

  setUsbVisible(true);
  audioSetAwake(true);
  touchSetAwake(true);
  return cause;
}

void sleepAsIfJustPluggedIn() {
  setUsbVisible(false);
  delay(1000);
  setUsbVisible(true);
  sleepNow();
}

void sleepStatsClear() { kept.check = 0; }

SleepStats sleepStats() {
  if (kept.check != kCheck) return {};
  SleepStats stats = {kept.times,        kept.milliseconds / 1000, kept.longest / 1000,  kept.percentBefore,
                      kept.percentAfter, kept.millivoltsBefore,    kept.millivoltsAfter, {}, kept.speakerOff};
  std::copy_n(kept.every10Min, kSleepSamples, stats.every10Min);
  return stats;
}

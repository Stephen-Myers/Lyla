#define XPOWERS_CHIP_AXP2101
#include "battery.h"

#include <Wire.h>
#include <XPowersLib.h>

#include "pins.h"

static XPowersPMU chip;
static bool ready = false;

bool batteryBegin() {
  ready = chip.begin(Wire, AXP2101_SLAVE_ADDRESS, PIN_SDA, PIN_SCL);
  if (!ready) return false;
  chip.enableBattDetection();
  chip.enableBattVoltageMeasure();
  chip.enableVbusVoltageMeasure();
  chip.setChargeTargetVoltage(XPOWERS_AXP2101_CHG_VOL_4V2);  // Waveshare's own value (3)
  return true;
}

BatteryInfo batteryRead() {
  // Without the power chip, assume USB: the watch then never sleeps by mistake.
  if (!ready) return {false, false, true, -1, 0};
  const bool present = chip.isBatteryConnect();
  return {present, present && chip.isCharging(), chip.isVbusIn(), present ? chip.getBatteryPercent() : -1,
          present ? chip.getBattVoltage() : 0};
}

#pragma once
struct BatteryInfo {
  bool present, charging, usbPower;
  int percent;  // -1 when unknown
};

bool batteryBegin();
BatteryInfo batteryRead();

// Lyla on the Waveshare ESP32-S3-Touch-AMOLED-2.06.
#include <Wire.h>
#include <lvgl.h>

#include "src/board/battery.h"
#include "src/board/display.h"
#include "src/board/flash_check.h"
#include "src/board/pins.h"
#include "src/board/rtc.h"
#include "src/board/touch.h"
#include "src/core/button.h"
#include "src/core/clock_text.h"
#include "src/core/command.h"
#include "src/core/power_state.h"
#include "src/ui/home_screen.h"

static PowerState power(0);
static Button powerButton;
static CommandReader commands;
static BatteryInfo battery = {false, false, true, -1};
static std::string parts;  // the chips that started, for "status"
static bool displayReady = false;
static bool screenOn = true;
static bool touched = false;
static uint32_t touchReportUntil = 0;  // "touch" command: report the next tap until then

static void startPart(const char* name, bool ok) {
  if (ok) {
    parts += (parts.empty() ? "" : ",") + std::string(name);
  } else {
    Serial.printf("err %s did not start\n", name);
  }
}

static void readTouch(lv_indev_t*, lv_indev_data_t* data) {
  static bool down = false;
  int x, y;
  const bool finger = touchRead(x, y);
  data->state = finger ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
  if (finger) {
    data->point.x = x;
    data->point.y = y;
    touched = true;
    if (!down && touchReportUntil) {
      Serial.printf("ok touch %d %d\n", x, y);
      touchReportUntil = 0;
    }
  }
  down = finger;
}

static void refreshHome() {
  WallTime now{};
  const bool valid = rtcRead(now);
  battery = batteryRead();
  if (displayReady) {
    homeUpdate(timeText(now, valid), dateText(now, valid),
               batteryText(battery.present, battery.percent, battery.charging));
  }
}

static void runCommand(const Command& c) {
  if (c.name == "ping") {
    Serial.println("ok pong");
  } else if (c.name == "info") {
    Serial.printf("ok info psram=%u flash=%u\n", ESP.getPsramSize(), ESP.getFlashChipSize());
  } else if (c.name == "flashcheck") {
    Serial.println(flashHighCheck() ? "ok flashcheck" : "err flashcheck");
  } else if (c.name == "time") {
    WallTime t;
    const bool ok = parseWallTime(c.arg, t) && rtcSet(t);
    Serial.println(ok ? "ok time" : "err time");
    refreshHome();
  } else if (c.name == "status") {
    WallTime now{};
    const bool valid = rtcRead(now);
    Serial.printf("ok status time=%s:%02d date=%s battery=%s usb=%d screen=%d parts=%s\n",
                  timeText(now, valid).c_str(), now.second, dateText(now, valid).c_str(),
                  batteryText(battery.present, battery.percent, battery.charging).c_str(), battery.usbPower, screenOn,
                  parts.c_str());
  } else if (c.name == "touch") {
    touchReportUntil = millis() + 10000;
    if (!touchReportUntil) touchReportUntil = 1;
  } else {
    Serial.println("err unknown command");
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // never wait for a PC that isn't listening
  pinMode(PIN_POWER_BUTTON, INPUT);
  pinMode(PIN_RTC_INT, INPUT_PULLUP);
  Wire.begin(PIN_SDA, PIN_SCL);

  displayReady = displayBegin();
  startPart("display", displayReady);
  startPart("touch", touchBegin());
  startPart("clock", rtcBegin());
  startPart("battery", batteryBegin());

  if (displayReady) {
    lv_indev_t* input = lv_indev_create();
    lv_indev_set_type(input, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(input, readTouch);
    homeBegin([] {});
  }
  refreshHome();
  power = PowerState(millis());
}

void loop() {
  Command c;
  while (Serial.available()) {
    if (commands.feed(static_cast<char>(Serial.read()), c)) runCommand(c);
  }

  const uint32_t now = millis();
  static uint32_t refreshedMs = 0;
  if (now - refreshedMs >= 1000) {
    refreshedMs = now;
    refreshHome();
  }
  if (touchReportUntil && static_cast<int32_t>(now - touchReportUntil) >= 0) {
    touchReportUntil = 0;
    Serial.println("err touch");
  }

  const bool released = powerButton.update(digitalRead(PIN_POWER_BUTTON) == HIGH, now);
  const PowerDecision decision = power.update({now, touched, released, false, battery.usbPower});
  touched = false;
  if (decision.screenOn != screenOn) {
    screenOn = decision.screenOn;
    if (displayReady) displaySetOn(screenOn);
  }
  if (displayReady && screenOn) lv_timer_handler();
  delay(5);
}

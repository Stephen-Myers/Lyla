// Lyla on the Waveshare ESP32-S3-Touch-AMOLED-2.06.
#include "src/board/flash_check.h"

static void runCommand(const String& line) {
  if (line == "ping") {
    Serial.println("ok pong");
  } else if (line == "info") {
    Serial.printf("ok info psram=%u flash=%u\n", ESP.getPsramSize(), ESP.getFlashChipSize());
  } else if (line == "flashcheck") {
    Serial.println(flashHighCheck() ? "ok flashcheck" : "err flashcheck");
  } else if (line.length()) {
    Serial.println("err unknown command");
  }
}

void setup() {
  Serial.begin(115200);
}

void loop() {
  if (Serial.available()) {
    String line = Serial.readStringUntil('\n');
    line.trim();
    runCommand(line);
  }
  delay(5);
}

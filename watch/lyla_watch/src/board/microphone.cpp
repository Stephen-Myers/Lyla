#include "microphone.h"

#include <Wire.h>

// Register values follow Espressif's ES7210 driver (esp-bsp, Apache-2.0). Waveshare's Arduino
// examples leave this chip off, and then recordings are silent.
struct Setting {
  uint8_t reg, value;
};

static constexpr uint8_t kAddress = 0x40;

static constexpr Setting kStart[] = {
    {0x00, 0xFF}, {0x00, 0x32},                              // reset
    {0x09, 0x30}, {0x0A, 0x30},                              // start-up timing
    {0x23, 0x2A}, {0x22, 0x0A}, {0x21, 0x2A}, {0x20, 0x0A},  // high-pass filters
    {0x11, 0x60}, {0x12, 0x00},                              // standard I2S, 16-bit, two channels
    {0x40, 0xC3},                                            // analog power
    {0x41, 0x70}, {0x42, 0x70},                              // microphone bias 2.87 V
    {0x43, 0x1A}, {0x44, 0x1A}, {0x45, 0x1A}, {0x46, 0x1A},  // gain 30 dB
    {0x47, 0x08}, {0x48, 0x08}, {0x49, 0x08}, {0x4A, 0x08},  // microphone power
    {0x07, 0x20}, {0x02, 0xC1}, {0x04, 0x01}, {0x05, 0x00},  // 16 kHz from a 4.096 MHz clock
    {0x06, 0x04}, {0x4B, 0x0F}, {0x4C, 0x0F},                // converters on
    {0x00, 0x71}, {0x00, 0x41},                              // go
};

static constexpr Setting kStop[] = {
    {0x47, 0xFF}, {0x48, 0xFF}, {0x49, 0xFF}, {0x4A, 0xFF}, {0x4B, 0xFF},
    {0x4C, 0xFF}, {0x40, 0xC0}, {0x01, 0x7F}, {0x06, 0x07},
};

template <size_t N>
static bool apply(const Setting (&settings)[N]) {
  for (const Setting& s : settings) {
    Wire.beginTransmission(kAddress);
    Wire.write(s.reg);
    Wire.write(s.value);
    if (Wire.endTransmission() != 0) return false;
  }
  return true;
}

bool microphoneBegin() { return apply(kStart); }

void microphoneSleep() { apply(kStop); }

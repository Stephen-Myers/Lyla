#pragma once
// Waveshare ESP32-S3-Touch-AMOLED-2.06.

constexpr int PIN_LCD_D0 = 4, PIN_LCD_D1 = 5, PIN_LCD_D2 = 6, PIN_LCD_D3 = 7;
constexpr int PIN_LCD_CLK = 11, PIN_LCD_CS = 12, PIN_LCD_RESET = 8;
constexpr int SCREEN_W = 410, SCREEN_H = 502;

constexpr int PIN_SDA = 15, PIN_SCL = 14;
constexpr int PIN_TOUCH_INT = 38, PIN_TOUCH_RESET = 9;

constexpr int PIN_I2S_MCLK = 16, PIN_I2S_BCLK = 41, PIN_I2S_LRCK = 45;
constexpr int PIN_I2S_OUT = 40, PIN_I2S_IN = 42;
constexpr int PIN_AMP = 46;  // high = speaker on

constexpr int PIN_POWER_BUTTON = 10;  // high = pressed
constexpr int PIN_RTC_INT = 39;       // low = clock alarm

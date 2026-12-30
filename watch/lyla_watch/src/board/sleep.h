#pragma once
#include <cstddef>
#include <cstdint>

enum class WakeCause { Button, Clock, Other };

/// Light sleep until the power button is pressed, the clock's alarm goes off, or USB is plugged in
/// (noticed within 3 s; a sleeping chip can't answer the PC). Returns at once,
/// without sleeping, when either is already active. The screen must be off.
WakeCause sleepNow();

/// Acts out plugging the cable in while asleep: drops off USB, comes back, and sleeps at once.
void sleepAsIfJustPluggedIn();

constexpr size_t kSleepSamples = 5;

struct SleepStats {
  uint32_t times, seconds;
  // The longest sleep, with the battery just before and after it.
  uint32_t longestSeconds;
  int percentBefore, percentAfter, millivoltsBefore, millivoltsAfter;
  int every10Min[kSleepSamples];  // millivolts 10, 20, ... minutes into it; 0 if it ended sooner
  bool speakerOff;                // whether the speaker chip confirmed powering down, last sleep
};
/// Sleep since power-on. Survives the restart that connecting USB causes.
SleepStats sleepStats();
/// Starts counting afresh.
void sleepStatsClear();

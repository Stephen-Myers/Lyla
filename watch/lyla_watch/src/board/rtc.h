#pragma once
#include "../core/clock_text.h"

bool rtcBegin();
/// False when the clock chip lost power and its time means nothing.
bool rtcRead(WallTime& out);
bool rtcSet(const WallTime& t);
/// Pulls the clock's interrupt pin low at that time.
bool rtcWakeAt(const WallTime& t);
/// The clock's alarm went off and hasn't been cleared.
bool rtcWakeActive();
void rtcClearWake();

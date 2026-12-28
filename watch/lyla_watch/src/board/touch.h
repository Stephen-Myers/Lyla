#pragma once
bool touchBegin();
/// False when no finger is on the screen.
bool touchRead(int& x, int& y);
/// Puts the touch chip to sleep, and wakes it again.
void touchSetAwake(bool awake);

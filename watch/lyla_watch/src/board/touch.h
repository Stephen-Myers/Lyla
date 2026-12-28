#pragma once
bool touchBegin();
/// False when no finger is on the screen.
bool touchRead(int& x, int& y);

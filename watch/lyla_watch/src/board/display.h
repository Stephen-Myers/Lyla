#pragma once
/// Starts the panel and LVGL.
bool displayBegin();
/// Off also puts the panel to sleep; what was drawn comes back with on. Takes about a quarter second.
void displaySetOn(bool on);

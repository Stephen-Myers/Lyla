#pragma once
#include <string>

/// Volume, mute and the connection, pulled down from the top of the first screen.
struct QuickSettings {
  int volume;  // 20 to 100, in steps of 20
  bool muted;
};
/// `onChange` hears of every change at once; `onClose` when the panel goes away.
void quickBegin(void (*onChange)(QuickSettings), void (*onClose)());
void quickOpen(QuickSettings now);
void quickClose();
bool quickIsOpen();
/// The connection, in words.
void quickLink(const std::string& text);

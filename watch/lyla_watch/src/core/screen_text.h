#pragma once
#include <string>

/// `utf8` with only what the screen's font can draw: curly quotes and dashes become plain ones, letters lose
/// their accents, and emoji and other scripts are left out. `lost` is set when more than emoji was left out.
std::string screenText(const std::string& utf8, bool* lost = nullptr);

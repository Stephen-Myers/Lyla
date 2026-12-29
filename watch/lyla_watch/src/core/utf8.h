#pragma once
#include <cstddef>
#include <cstdint>
#include <string>

inline void utf8Append(std::string& out, uint32_t code) {
  if (code < 0x80) {
    out += static_cast<char>(code);
    return;
  }
  const int more = code < 0x800 ? 1 : code < 0x10000 ? 2 : 3;
  static constexpr uint8_t kFirst[] = {0, 0xC0, 0xE0, 0xF0};
  out += static_cast<char>(kFirst[more] | (code >> (6 * more)));
  for (int i = more - 1; i >= 0; i--) out += static_cast<char>(0x80 | ((code >> (6 * i)) & 0x3F));
}

/// The character at `at`, which moves past it. 0 for a broken byte, of which it skips one.
inline uint32_t utf8Next(const std::string& text, size_t& at) {
  const auto first = static_cast<uint8_t>(text[at++]);
  if (first < 0x80) return first;
  const int more = first >= 0xF0 && first < 0xF8 ? 3 : first >= 0xE0 && first < 0xF0 ? 2 : first >= 0xC2 && first < 0xE0 ? 1 : 0;
  if (!more || at + static_cast<size_t>(more) > text.size()) return 0;
  uint32_t code = first & (0x3F >> more);
  for (int i = 0; i < more; i++) {
    const auto next = static_cast<uint8_t>(text[at + static_cast<size_t>(i)]);
    if ((next & 0xC0) != 0x80) return 0;
    code = (code << 6) | (next & 0x3F);
  }
  at += static_cast<size_t>(more);
  return code;
}

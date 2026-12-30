#include "screen_text.h"

#include "utf8.h"

/// What to draw for a character beyond ASCII; empty leaves it out.
static const char* plain(uint32_t code) {
  switch (code) {
    case 0x2018: case 0x2019: case 0x201A: case 0x2032: return "'";
    case 0x201C: case 0x201D: case 0x201E: case 0xAB: case 0xBB: case 0x2033: return "\"";
    case 0x2010: case 0x2011: case 0x2012: case 0x2013: case 0x2014: case 0x2015: case 0x2212: return "-";
    case 0x2026: return "...";
    case 0xA0: case 0x2002: case 0x2003: case 0x2009: case 0x200A: case 0x202F: return " ";
    case 0xB0: return "\u00B0";    // the font has these two
    case 0x2022: return "\u2022";
    case 0xC6: return "AE";
    case 0xDF: return "ss";
    case 0xE6: return "ae";
    case 0x152: return "OE";
    case 0x153: return "oe";
    case 0xD7: return "x";
    case 0xF7: return "/";
    default: break;
  }
  static const char* const kLetters[64] = {
      "A", "A", "A", "A", "A", "A", "", "C", "E", "E", "E", "E", "I", "I", "I", "I", "D", "N", "O", "O", "O", "O",
      "O", "",  "O", "U", "U", "U", "U", "Y", "T", "", "a", "a", "a", "a", "a", "a", "",  "c", "e", "e", "e", "e",
      "i", "i", "i", "i", "d", "n", "o", "o", "o", "o", "o", "",  "o", "u", "u", "u", "u", "y", "t", "y"};
  return code >= 0xC0 && code < 0x100 ? kLetters[code - 0xC0] : "";
}

/// Emoji, and the invisible characters that shape them: nothing is misread without these.
static bool decoration(uint32_t code) {
  return (code >= 0x200B && code <= 0x200F) || (code >= 0xFE00 && code <= 0xFE0F) || (code >= 0x2600 && code <= 0x27BF) ||
         (code >= 0x1F000 && code <= 0x1FAFF);
}

std::string screenText(const std::string& utf8, bool* lost) {
  std::string out;
  for (size_t at = 0; at < utf8.size();) {
    const uint32_t code = utf8Next(utf8, at);
    const char ascii[2] = {static_cast<char>(code), 0};
    const char* add = code >= 0x80 ? plain(code) : code == '\n' || (code >= 0x20 && code < 0x7F) ? ascii : "";
    if (lost && !*add && code != '\r' && !decoration(code)) *lost = true;
    // Leaving a character out must not leave two spaces.
    if (*add == ' ' && !out.empty() && out.back() == ' ') continue;
    out += add;
  }
  return out;
}

#include "command.h"

static constexpr size_t kMaxLine = 256;

bool CommandReader::feed(char c, Command& out) {
  if (c == '\r') return false;
  if (c != '\n') {
    if (line_.size() < kMaxLine) line_ += c;
    else overlong_ = true;
    return false;
  }
  const std::string line = overlong_ ? "" : line_;
  line_.clear();
  overlong_ = false;

  const size_t start = line.find_first_not_of(' ');
  if (start == std::string::npos) return false;
  const size_t space = line.find(' ', start);
  out.name = line.substr(start, space - start);
  const size_t arg = space == std::string::npos ? space : line.find_first_not_of(' ', space);
  out.arg = arg == std::string::npos ? "" : line.substr(arg);
  return true;
}

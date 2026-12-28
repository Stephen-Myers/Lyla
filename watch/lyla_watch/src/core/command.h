#pragma once
#include <string>

struct Command {
  std::string name, arg;
};

/// Builds "name argument" lines from serial characters.
class CommandReader {
 public:
  /// True when `c` completed a line. Blank and overlong lines are dropped.
  bool feed(char c, Command& out);

 private:
  std::string line_;
  bool overlong_ = false;
};

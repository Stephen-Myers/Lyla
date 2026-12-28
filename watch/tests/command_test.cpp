#include "command.h"

#include <vector>

#include "check.h"

static std::vector<Command> read(const std::string& text) {
  CommandReader reader;
  std::vector<Command> found;
  Command c;
  for (char ch : text) {
    if (reader.feed(ch, c)) found.push_back(c);
  }
  return found;
}

int main() {
  auto c = read("time 2026-12-27T10:00:00\r\n");
  CHECK(c.size() == 1 && c[0].name == "time" && c[0].arg == "2026-12-27T10:00:00");
  c = read("ping\n");
  CHECK(c.size() == 1 && c[0].name == "ping" && c[0].arg.empty());
  CHECK(read("\n\r\n  \n").empty());
  CHECK(read("ping").empty());
  c = read(std::string(128, 'a') + "\n");
  CHECK(c.size() == 1);
  c = read(std::string(129, 'a') + "\nping\n");
  CHECK(c.size() == 1 && c[0].name == "ping");
  return failures != 0;
}

#pragma once
#include <string>
#include <vector>

struct WifiLogin {
  std::string name, password;
};

/// The PC this watch belongs to. `key` is 64 hex digits.
struct PcPairing {
  std::string id, key, computer;
  int port = 0;
  std::vector<std::string> addresses;
};

/// What the "wifi" command takes: the name and password in hex, or "-" for no password. On a bad
/// line `out` stays as it was.
bool parseWifi(const std::string& arg, WifiLogin& out);
/// What the "pair" command takes: id, key, port, computer name, addresses with commas between.
bool parsePairing(const std::string& arg, PcPairing& out);

#include "setup_line.h"

#include <cstdlib>

static std::vector<std::string> split(const std::string& text, char by) {
  std::vector<std::string> parts;
  size_t from = 0;
  for (size_t at; (at = text.find(by, from)) != std::string::npos; from = at + 1) parts.push_back(text.substr(from, at - from));
  parts.push_back(text.substr(from));
  for (const std::string& part : parts) {
    if (part.empty()) return {};
  }
  return parts;
}

static bool isHex(const std::string& text) { return text.find_first_not_of("0123456789abcdefABCDEF") == std::string::npos; }

static bool unhex(const std::string& hex, std::string& out) {
  if (hex.size() % 2 || !isHex(hex)) return false;
  for (size_t i = 0; i < hex.size(); i += 2) {
    const char letter = static_cast<char>(std::strtol(hex.substr(i, 2).c_str(), nullptr, 16));
    if (!letter) return false;
    out += letter;
  }
  return true;
}

bool parseWifi(const std::string& arg, WifiLogin& out) {
  const auto parts = split(arg, ' ');
  WifiLogin wifi;
  if (parts.size() != 2 || !unhex(parts[0], wifi.name) || wifi.name.size() > 32) return false;
  if (parts[1] != "-" && (!unhex(parts[1], wifi.password) || wifi.password.size() < 8 || wifi.password.size() > 64)) return false;
  out = wifi;
  return true;
}

bool parsePairing(const std::string& arg, PcPairing& out) {
  const auto parts = split(arg, ' ');
  if (parts.size() != 5) return false;
  PcPairing pc;
  pc.id = parts[0];
  pc.key = parts[1];
  pc.port = parts[2].size() <= 5 && parts[2].find_first_not_of("0123456789") == std::string::npos ? std::atoi(parts[2].c_str()) : 0;
  pc.computer = parts[3];
  pc.addresses = split(parts[4], ',');
  if (pc.id.size() > 40 || pc.key.size() != 64 || !isHex(pc.key) || pc.port < 1 || pc.port > 65535 || pc.addresses.empty()) return false;
  out = pc;
  return true;
}

#include "setup_line.h"

#include "check.h"

int main() {
  WifiLogin wifi;
  // A name may end in a space, which is part of it.
  CHECK(parseWifi("486f6d6520 70617373776f7264", wifi) && wifi.name == "Home " && wifi.password == "password");
  CHECK(parseWifi("f09f9880 -", wifi) && wifi.name == "\xF0\x9F\x98\x80" && wifi.password.empty());
  for (const char* bad : {"", "486f", "- 70617373776f7264", "486 70617373776f7264", "486x 70617373776f7264", "486f 7061",
                          "486f 70617373776f7264 00", "480f00 70617373776f7264"}) {
    CHECK(!parseWifi(bad, wifi));
  }
  CHECK(!parseWifi(std::string(66, '6') + " -", wifi));          // over 32 bytes
  CHECK(!parseWifi("48 " + std::string(130, '6'), wifi));        // over 64
  CHECK(wifi.name == "\xF0\x9F\x98\x80");                        // a bad line changes nothing

  const std::string key(64, 'a');
  PcPairing pc;
  CHECK(parsePairing("lyla-watch-abcd1234 " + key + " 47820 MY-PC 192.168.1.5,10.0.0.2", pc));
  CHECK(pc.id == "lyla-watch-abcd1234" && pc.key == key && pc.port == 47820 && pc.computer == "MY-PC");
  CHECK(pc.addresses.size() == 2 && pc.addresses[1] == "10.0.0.2");
  for (const std::string& bad : {"x " + key + " 47820 MY-PC", "x " + key + " 0 MY-PC 1.2.3.4", "x " + key + " 70000 MY-PC 1.2.3.4",
                                 "x " + key.substr(1) + " 1 MY-PC 1.2.3.4", "x " + key.substr(1) + "g 1 MY-PC 1.2.3.4",
                                 "x " + key + " 1 MY-PC 1.2.3.4 more", "x " + key + " 1 MY-PC 1.2.3.4,",
                                 std::string(41, 'x') + " " + key + " 1 MY-PC 1.2.3.4", std::string()}) {
    CHECK(!parsePairing(bad, pc));
  }
  CHECK(pc.computer == "MY-PC");
  return failures ? 1 : 0;
}

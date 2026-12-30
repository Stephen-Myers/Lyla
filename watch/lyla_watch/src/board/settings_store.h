#pragma once
#include "../core/setup_line.h"

/// What the watch keeps through restarts and new programs. Main loop only.
struct Settings {
  WifiLogin wifi;
  PcPairing pc;
  int volume = 80;  // 0 to 100
  bool muted = false;
};

Settings settingsLoad();
bool settingsSaveWifi(const WifiLogin& wifi);
bool settingsSavePairing(const PcPairing& pc);
void settingsSaveSound(int volume, bool muted);
/// Forgets the Wi-Fi and the pairing.
bool settingsForget();

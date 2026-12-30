#include "settings_store.h"

#include <Preferences.h>

static constexpr const char* kPlace = "lyla";
static constexpr const char *kWifiName = "wifi-name", *kWifiPassword = "wifi-pass", *kPairing = "pairing",
                            *kVolume = "volume", *kMuted = "muted";

static std::string text(Preferences& store, const char* key) {
  return store.isKey(key) ? std::string(store.getString(key).c_str()) : std::string();
}

Settings settingsLoad() {
  Settings settings;
  Preferences store;
  if (!store.begin(kPlace, true)) return settings;  // nothing was ever saved
  settings.wifi.name = text(store, kWifiName);
  settings.wifi.password = text(store, kWifiPassword);
  parsePairing(text(store, kPairing), settings.pc);
  settings.volume = store.getInt(kVolume, settings.volume);
  settings.muted = store.getBool(kMuted, settings.muted);
  store.end();
  return settings;
}

static bool save(Preferences& store, const char* key, const std::string& value) {
  if (value.empty()) return !store.isKey(key) || store.remove(key);
  return store.putString(key, value.c_str()) == value.size();
}

bool settingsSaveWifi(const WifiLogin& wifi) {
  Preferences store;
  return store.begin(kPlace, false) && save(store, kWifiName, wifi.name) && save(store, kWifiPassword, wifi.password);
}

bool settingsSavePairing(const PcPairing& pc) {
  std::string line = pc.id + " " + pc.key + " " + std::to_string(pc.port) + " " + pc.computer + " ";
  for (size_t i = 0; i < pc.addresses.size(); i++) line += (i ? "," : "") + pc.addresses[i];
  Preferences store;
  return store.begin(kPlace, false) && save(store, kPairing, line);
}

void settingsSaveSound(int volume, bool muted) {
  Preferences store;
  if (!store.begin(kPlace, false)) return;
  store.putInt(kVolume, volume);
  store.putBool(kMuted, muted);
}

bool settingsForget() {
  Preferences store;
  return store.begin(kPlace, false) && save(store, kWifiName, "") && save(store, kWifiPassword, "") && save(store, kPairing, "");
}

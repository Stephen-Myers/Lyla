#pragma once
#include <algorithm>
#include <array>
#include <cstdint>

/// One access point: where to find it without searching every channel.
struct Router {
  std::array<uint8_t, 6> address = {};
  uint8_t channel = 0;
};

/// What the router lent the watch, as IPAddress keeps them.
struct Lease {
  uint32_t address = 0, gateway = 0, mask = 0;
};

/// How to get on the Wi-Fi: straight to the router that worked last, or by searching.
class JoinPlan {
 public:
  /// A new try begins. Returns the router to go straight to, or null to search.
  const Router* start(uint32_t now) {
    startedAt_ = now;
    direct_ = known_;
    return direct_ ? &router_ : nullptr;
  }
  /// Joined, through `router`.
  void joined(const Router& router) {
    router_ = router;
    known_ = true;
  }
  /// Still joined at `now`.
  void alive(uint32_t now) { startedAt_ = now; }
  /// Not joined. True when it is time for a new try; `refused` when this one, or the connection, broke off.
  bool startOver(uint32_t now, bool refused) {
    if (now - startedAt_ < (direct_ ? kDirectMs : kSearchMs) && !(direct_ && refused)) return false;
    if (direct_) forget();
    return true;
  }
  /// The router lent an address for so many seconds.
  void leased(const Lease& lease, uint32_t seconds, uint32_t now) {
    lease_ = lease;
    leasedAt_ = now;
    // After half the time it wants to be asked again.
    leaseMs_ = std::min(seconds, kLongestLease) / 2 * 1000;
  }
  /// For a direct try: the address to go on using, or null to ask for one.
  const Lease* lease(uint32_t now) const { return direct_ && now - leasedAt_ < leaseMs_ ? &lease_ : nullptr; }
  void dropLease() { leaseMs_ = 0; }
  void forget() {
    known_ = direct_ = false;
    dropLease();
  }

 private:
  static constexpr uint32_t kDirectMs = 3000, kSearchMs = 12000;
  static constexpr uint32_t kLongestLease = 86400;
  Router router_;
  bool known_ = false, direct_ = false;
  uint32_t startedAt_ = 0;
  Lease lease_;
  uint32_t leasedAt_ = 0, leaseMs_ = 0;
};

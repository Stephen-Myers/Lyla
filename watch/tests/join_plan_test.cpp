#include "join_plan.h"

#include "check.h"

static void joins(uint32_t t) {
  const Router home{{1, 2, 3, 4, 5, 6}, 6};
  JoinPlan plan;
  CHECK(!plan.start(t));  // nothing known: search, and give that time
  CHECK(!plan.startOver(t + 11999, false) && !plan.startOver(t + 100, true));
  CHECK(plan.startOver(t + 12000, false));
  CHECK(!plan.start(t + 12000));
  plan.joined(home);

  const Router* to = plan.start(t + 20000);
  CHECK(to && to->channel == 6 && to->address == home.address);
  CHECK(!plan.startOver(t + 22999, false));
  // It isn't there any more: search from now on.
  CHECK(plan.startOver(t + 23000, false));
  CHECK(!plan.start(t + 23000));
  CHECK(!plan.startOver(t + 23000 + 11999, false));

  // Turned away: search at once.
  plan.joined(home);
  CHECK(plan.start(t + 30000));
  CHECK(plan.startOver(t + 30050, true));
  CHECK(!plan.start(t + 30050));

  // Joined directly and lost much later, perhaps by walking to another router.
  plan.joined(home);
  CHECK(plan.start(t + 40000));
  plan.joined(home);
  plan.alive(t + 90000);
  CHECK(!plan.startOver(t + 90020, false));
  CHECK(plan.startOver(t + 90020, true));
  CHECK(!plan.start(t + 90020));

  plan.joined(home);
  plan.forget();  // other Wi-Fi details
  CHECK(!plan.start(t + 95000));
}

static void keepsItsAddress(uint32_t t) {
  const Router home{{1, 2, 3, 4, 5, 6}, 6};
  const Lease lease{0x0101A8C0, 0x0100A8C0, 0x00FFFFFF};
  JoinPlan plan;
  plan.start(t);
  CHECK(!plan.lease(t));
  plan.joined(home);
  plan.leased(lease, 7200, t);
  CHECK(!plan.lease(t));  // this try is a search

  plan.start(t + 10000);
  const Lease* kept = plan.lease(t + 10000);
  CHECK(kept && kept->address == lease.address && kept->gateway == lease.gateway && kept->mask == lease.mask);
  // Until half of it is over: from then on the router wants to be asked.
  plan.start(t + 3599000);
  CHECK(plan.lease(t + 3599000));
  plan.start(t + 3600000);
  CHECK(!plan.lease(t + 3600000));
  plan.leased(lease, 0xFFFFFFFF, t);  // for ever: a day will do
  CHECK(plan.lease(t + 43199000) && !plan.lease(t + 43200000));

  // It turned out not to work: ask again, but the router is still known.
  plan.dropLease();
  CHECK(plan.start(t + 10000) && !plan.lease(t + 10000));
  plan.leased(lease, 0, t);  // the router didn't say how long
  CHECK(!plan.lease(t));

  // The router is gone, so its address is no good either.
  plan.leased(lease, 7200, t);
  plan.start(t + 20000);
  CHECK(plan.startOver(t + 23000, false));
  plan.start(t + 23000);
  plan.joined(home);
  plan.start(t + 24000);
  CHECK(!plan.lease(t + 24000));
}

int main() {
  keepsItsAddress(1000);
  keepsItsAddress(0xFFFFFFFFu - 5000);
  joins(1000);
  joins(0xFFFFFFFFu - 25000);  // the clock's counter starts again on the way
  return failures ? 1 : 0;
}

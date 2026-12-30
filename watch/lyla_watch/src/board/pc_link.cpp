#include "pc_link.h"

#include <ESPmDNS.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>
#include <esp_heap_caps.h>
#include <esp_netif_net_stack.h>
#include <lwip/dhcp.h>
#include <lwip/netif.h>
#include <lwip/prot/dhcp.h>
#include <mbedtls/platform.h>

#include <algorithm>
#include <atomic>
#include <deque>
#include <mutex>
#include <vector>

#include "../core/join_plan.h"
#include "../core/link_message.h"
#include "audio.h"

static constexpr int kConnectMs = 1500;         // to a computer on the same network
static constexpr uint32_t kSilenceMs = 5000, kPingMs = 1500, kPlayedMs = 250;
static constexpr uint32_t kFirstRetryMs = 1000, kLongestRetryMs = 8000;
static constexpr uint32_t kShortestQuestion = AUDIO_RATE / 2;  // what the PC accepts
static constexpr int kReadsAtOnce = 8;  // so that sending gets its turn

// Shared by the main loop and the link's task; hold `lock` to touch any of it.
static std::mutex lock;
static WifiLogin login;
static PcPairing pc;
static uint32_t settingsChange = 0;
static bool wanted = false;
static std::deque<BrainEvent> events;
static std::vector<std::string> outbox;  // messages for the PC
static bool listening = false;           // the PC should know that somebody is talking to the watch
static uint32_t turn = 0;                // whose answer is coming; 0 for nobody's
static struct {
  const int16_t* samples = nullptr;
  size_t count = 0, sent = 0;
} question;
static PcLink::Voice voiceTo = PcLink::Voice::Wait;
static uint32_t announced = 0, received = 0;  // this turn's sound
static bool ours = false;                     // the sound now arriving belongs to this turn
static std::string missing;

static std::atomic<bool> isResting{true}, isWifi{false}, hurry{false};
static std::atomic<BrainState> current{BrainState::Off};
static std::atomic<uint32_t> address{0};
// When the radio went on, and how long after that each step was done, in ms.
static std::atomic<uint32_t> radioAt{0}, tookJoin{0}, tookAddress{0}, tookPc{0};
static std::atomic<int> refusal{0};  // why the last try to join the Wi-Fi failed, as wifi_err_reason_t
static TaskHandle_t task = nullptr;

// The task's own.
static NetworkClientSecure* client = nullptr;
static LinkReader* reader = nullptr;
static bool connected = false, welcomed = false;
static uint32_t heardAt = 0, pingAt = 0, playedAt = 0;
static std::vector<int16_t> held;  // sound the speaker has no room for yet
static size_t heldFrom = 0;
static uint8_t arrived[1024];  // read, but not looked at yet
static size_t arrivedCount = 0, arrivedAt = 0;

/// Encryption needs blocks of 16 KB, which internal memory hasn't got to spare.
static void* roomyCalloc(size_t count, size_t size) {
  void* got = nullptr;
  if (count * size < 1024) got = heap_caps_calloc(count, size, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  return got ? got : heap_caps_calloc(count, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
}

static uint32_t playedNow() {  // hold `lock`
  switch (voiceTo) {
    case PcLink::Voice::Wait: return 0;
    case PcLink::Voice::Play: return streamPlayed();
    default: return received;
  }
}

static bool write(const void* data, size_t size) {
  const auto* bytes = static_cast<const uint8_t*>(data);
  while (size) {
    const size_t sent = client->write(bytes, size);
    if (!sent || !client->connected()) return false;
    bytes += sent;
    size -= sent;
  }
  return true;
}

static bool say(const std::string& json) {
  const std::string frame = linkMessage(json);
  return write(frame.data(), frame.size());
}

static void hangUp() {
  if (connected) client->stop();
  connected = welcomed = false;
  held.clear();
  heldFrom = 0;
  std::lock_guard<std::mutex> hold(lock);
  // Whoever is waiting for an answer won't get one.
  if (current == BrainState::Ready || question.samples || turn) events.push_back({BrainEvent::Lost});
  question = {};
  turn = 0;
  ours = false;
  outbox.clear();
  current = BrainState::Connecting;
}

static HeadMood moodNamed(const std::string& name) {
  static constexpr const char* kNames[] = {"neutral", "happy", "sad", "angry", "surprised", "relaxed"};
  for (int i = 0; i < 6; i++) {
    if (name == kNames[i]) return static_cast<HeadMood>(i);
  }
  return HeadMood::Neutral;
}

/// False when the PC sent something that isn't ours.
static bool receive(const LinkFrame& frame) {
  if (frame.kind == kLinkSound) {
    const size_t count = frame.size / 2;
    std::lock_guard<std::mutex> hold(lock);
    if (!ours) return true;
    received += count;
    if (received > announced) return false;
    if (voiceTo != PcLink::Voice::Drop) {
      held.resize(count);
      memcpy(held.data(), frame.body, frame.size);
      heldFrom = 0;
    }
    return true;
  }
  FlatJson json;
  if (!json.parse(reinterpret_cast<const char*>(frame.body), frame.size)) return false;
  const std::string type = json.text("type");
  if (!welcomed) {
    if (type != "welcome" || json.number("version", 0) != kLinkVersion) return false;
    welcomed = true;
    if (!tookPc) tookPc = millis() - radioAt;
    std::lock_guard<std::mutex> hold(lock);
    missing = json.text("missing");
    if (listening) outbox.push_back(JsonLine("listen").done());
    current = BrainState::Ready;
    return true;
  }
  BrainEvent event{BrainEvent::Say};
  event.turn = static_cast<uint32_t>(json.number("turn", 0));
  event.text = json.text("text");
  std::lock_guard<std::mutex> hold(lock);
  if (type == "say") {
    ours = turn && event.turn == turn;
    if (!ours) return true;
    event.mood = moodNamed(json.text("mood"));
    event.at = announced;
    event.samples = static_cast<uint32_t>(std::max(0L, json.number("samples", 0)));
    announced += event.samples;
  } else if (type == "note") {
    event.kind = BrainEvent::Note;
  } else if (type == "done") {
    event.kind = BrainEvent::Done;
    if (event.turn == turn) turn = 0;
  } else if (type == "confirm") {
    event.kind = BrainEvent::Confirm;
    event.id = json.text("id");
    event.text = json.text("message");
    event.whole = json.flag("whole");
  } else if (type == "closed") {
    event.kind = BrainEvent::Closed;
    event.id = json.text("id");
  } else {
    return true;  // pong, accepted, state
  }
  events.push_back(event);
  return true;
}

/// Hands waiting sound to the speaker. True when none is waiting any more.
static bool playHeld() {
  std::lock_guard<std::mutex> hold(lock);
  if (voiceTo == PcLink::Voice::Drop || !ours) heldFrom = held.size();
  if (voiceTo == PcLink::Voice::Play && heldFrom < held.size()) {
    heldFrom += streamWrite(held.data() + heldFrom, held.size() - heldFrom);
    if (heldFrom == held.size() && received == announced) streamGo();
  }
  return heldFrom >= held.size();
}

static bool sendQuestion() {
  static uint8_t frame[5 + kLinkMaxSound];
  size_t count;
  bool last;
  uint32_t asking;
  {
    std::lock_guard<std::mutex> hold(lock);
    if (!question.samples || !outbox.empty()) return true;  // "ask" goes first
    const size_t whole = std::max<size_t>(question.count, kShortestQuestion);
    count = std::min(kLinkMaxSound / 2, whole - question.sent);
    const size_t real = question.sent < question.count ? std::min(count, question.count - question.sent) : 0;
    memcpy(frame + 5, question.samples + std::min(question.sent, question.count), real * 2);
    memset(frame + 5 + real * 2, 0, (count - real) * 2);
    question.sent += count;
    last = question.sent == whole;
    if (last) question = {};
    asking = turn;
  }
  linkHeader(kLinkSound, count * 2, frame);
  if (!write(frame, 5 + count * 2)) return false;
  if (last) {
    std::lock_guard<std::mutex> hold(lock);
    BrainEvent event{BrainEvent::Sent};
    event.turn = asking;
    events.push_back(event);
  }
  return true;
}

static bool sendPlayed() {
  static uint32_t told = 0, toldTurn = 0;  // what the PC knows
  uint32_t of, count;
  {
    std::lock_guard<std::mutex> hold(lock);
    if (!turn || !announced) return true;
    of = turn;
    count = playedNow();
    if (of == toldTurn && count == told) return true;
    if (count < announced && millis() - playedAt < kPlayedMs) return true;
  }
  playedAt = millis();
  told = count;
  toldTurn = of;
  return say(JsonLine("played").add("turn", static_cast<long>(of)).add("samples", static_cast<long>(count)).done());
}

/// One round of talking with the PC. Null, or why the connection is over.
static const char* talk() {
  bool room = playHeld();
  for (int reads = 0; room && reads < kReadsAtOnce;) {
    if (arrivedAt == arrivedCount) {
      if (client->available() <= 0) break;
      const int count = client->read(arrived, sizeof arrived);
      if (count <= 0) return "reading failed";
      arrivedCount = count;
      arrivedAt = 0;
      heardAt = millis();
      reads++;
    }
    // What follows a frame of sound waits until the speaker has taken that.
    while (room && arrivedAt < arrivedCount) {
      const bool whole = reader->feed(arrived[arrivedAt++]);
      if (reader->broken() || (whole && !receive(reader->frame()))) return "it sent something wrong";
      if (whole) room = playHeld();
    }
  }
  if (!room) heardAt = millis();  // it may well have said something: we aren't looking
  if (millis() - heardAt >= kSilenceMs) return "it went silent";
  std::vector<std::string> now;
  if (welcomed) {
    std::lock_guard<std::mutex> hold(lock);
    now.swap(outbox);
  }
  for (const std::string& json : now) {
    if (!say(json)) return "sending failed";
  }
  if (welcomed && (!sendQuestion() || !sendPlayed())) return "sending failed";
  // Always, however much else is said: only a ping gets an answer.
  if (welcomed && millis() - pingAt >= kPingMs) {
    pingAt = millis();
    if (!say(JsonLine("ping").done())) return "sending failed";
  }
  return client->connected() ? nullptr : "it was closed";
}

static bool connectTo(const IPAddress& to, int port) {
  if (to == IPAddress() || !client->connect(to, port, kConnectMs)) return false;
  connected = true;
  delete reader;
  reader = new LinkReader();
  heardAt = millis();
  arrivedCount = arrivedAt = 0;
  // Only now are keys exchanged, so this fails when the pairing is out of date.
  if (say(JsonLine("hello").add("version", kLinkVersion).done())) return true;
  client->stop();
  connected = false;
  return false;
}

/// Tries every place the PC may be, the one that worked last first.
static bool connect(PcPairing& to, IPAddress& last) {
  client->setPreSharedKey(to.id.c_str(), to.key.c_str());
  client->setHandshakeTimeout(4);
  if (connectTo(last, to.port)) return true;
  for (const std::string& one : to.addresses) {
    IPAddress place;
    if (place.fromString(one.c_str()) && place != last && connectTo(place, to.port)) {
      last = place;
      return true;
    }
  }
  if (!MDNS.begin("lyla-watch")) return false;
  const IPAddress place = MDNS.queryHost(to.computer.c_str(), 1500);
  MDNS.end();
  if (place == IPAddress() || !connectTo(place, to.port)) return false;
  last = place;
  return true;
}

static JoinPlan plan;
static std::atomic<PcLink::Memory> spoil{PcLink::Memory::Nothing};
static bool oldAddress = false;  // using the last one again, without asking the router

static void join(const WifiLogin& wifi) {
  refusal = 0;
  const char* password = wifi.password.empty() ? nullptr : wifi.password.c_str();
  const PcLink::Memory wrong = spoil.exchange(PcLink::Memory::Nothing);
  if (wrong == PcLink::Memory::Router) plan.joined({{2, 0, 0, 0, 0, 1}, 1});
  if (wrong == PcLink::Memory::Address) plan.leased({IPAddress(10, 9, 8, 7), IPAddress(10, 9, 8, 1), IPAddress(255, 255, 255, 0)}, 7200, millis());
  const Router* router = plan.start(millis());
  const Lease* lease = plan.lease(millis());
  oldAddress = lease;
  // All zero means: ask the router.
  if (lease) WiFi.config(IPAddress(lease->address), IPAddress(lease->gateway), IPAddress(lease->mask), IPAddress(lease->gateway));
  else WiFi.config(IPAddress(), IPAddress(), IPAddress());
  if (router) {
    WiFi.begin(wifi.name.c_str(), password, router->channel, router->address.data());
  } else {
    WiFi.begin(wifi.name.c_str(), password);
  }
}

/// Seconds the router lent the address for, or 0.
static uint32_t leaseSeconds() {
  auto* net = static_cast<netif*>(esp_netif_get_netif_impl(WiFi.STA.netif()));
  const dhcp* asked = net ? netif_dhcp_data(net) : nullptr;
  return asked && asked->state == DHCP_STATE_BOUND ? asked->offered_t0_lease : 0;
}

static void radioOff() {
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
  isWifi = false;
  address = 0;
}

static void linkTask(void*) {
  client = new NetworkClientSecure();
  WifiLogin wifi;
  PcPairing to;
  IPAddress last;
  uint32_t change = 0, retryAt = 0, retryMs = kFirstRetryMs;
  bool radio = false;
  for (;;) {
    bool on;
    {
      std::lock_guard<std::mutex> hold(lock);
      on = wanted && !login.name.empty() && !pc.id.empty() && settingsChange == change;
      if (settingsChange != change) {
        change = settingsChange;
        wifi = login;
        to = pc;
        last = IPAddress();
        plan.forget();
      }
    }
    if (!on) {
      if (radio) {
        hangUp();
        radioOff();
      }
      radio = false;
      current = BrainState::Off;
      isResting = true;
      ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(200));
      continue;
    }
    isResting = false;
    if (!radio) {
      radio = true;
      current = BrainState::Connecting;
      radioAt = millis();
      tookJoin = tookAddress = tookPc = 0;
      WiFi.persistent(false);
      WiFi.mode(WIFI_STA);
      join(wifi);
    }
    if (WiFi.status() != WL_CONNECTED) {
      isWifi = false;
      if (connected) hangUp();
      if (plan.startOver(millis(), refusal != 0)) {
        WiFi.disconnect();
        join(wifi);
      }
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    if (!isWifi) {
      retryAt = millis();
      Router router;
      if (const uint8_t* place = WiFi.BSSID()) {
        std::copy_n(place, router.address.size(), router.address.begin());
        router.channel = WiFi.channel();
        plan.joined(router);
        if (!oldAddress) {
          plan.leased({WiFi.localIP(), WiFi.gatewayIP(), WiFi.subnetMask()}, leaseSeconds(), millis());
        }
      }
      if (!tookAddress) tookAddress = millis() - radioAt;
      retryMs = kFirstRetryMs;
      address = static_cast<uint32_t>(WiFi.localIP());
      isWifi = true;
      refusal = 0;
    }
    plan.alive(millis());
    if (hurry.exchange(false) && !connected) retryAt = millis();
    if (!connected) {
      if (static_cast<int32_t>(millis() - retryAt) >= 0) {
        if (connect(to, last)) {
          retryMs = kFirstRetryMs;
        } else if (oldAddress) {
          // Perhaps the PC is off, perhaps the address is no good any more. Ask for one to be sure.
          plan.dropLease();
          radioOff();
          radio = false;
          continue;
        } else {
          retryAt = millis() + retryMs;
          retryMs = std::min(retryMs * 2, kLongestRetryMs);
        }
      }
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    if (const char* why = talk()) {
      Serial.printf("ok link lost: %s\n", why);
      hangUp();
      retryAt = millis() + kFirstRetryMs;
    }
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

void PcLink::begin() {
  mbedtls_platform_set_calloc_free(roomyCalloc, heap_caps_free);
  WiFi.onEvent([](arduino_event_id_t, arduino_event_info_t info) { refusal = info.wifi_sta_disconnected.reason; },
               ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.onEvent([](arduino_event_id_t, arduino_event_info_t) { if (!tookJoin) tookJoin = millis() - radioAt; },
               ARDUINO_EVENT_WIFI_STA_CONNECTED);
  xTaskCreatePinnedToCore(linkTask, "link", 12288, nullptr, 3, &task, 0);
}

void PcLink::use(const WifiLogin& wifi, const PcPairing& to) {
  std::lock_guard<std::mutex> hold(lock);
  login = wifi;
  pc = to;
  settingsChange++;
}

bool PcLink::paired() const {
  std::lock_guard<std::mutex> hold(lock);
  return !pc.id.empty() && !login.name.empty();
}

void PcLink::want(bool on) {
  std::lock_guard<std::mutex> hold(lock);
  if (wanted == on) return;
  wanted = on;
  if (on) isResting = false;
  if (task) xTaskNotifyGive(task);
}

void PcLink::misremember(Memory what) { spoil = what; }

bool PcLink::resting() const { return isResting; }
bool PcLink::wifi() const { return isWifi; }
BrainState PcLink::state() const { return current; }

void PcLink::listen() {
  std::lock_guard<std::mutex> hold(lock);
  question = {};
  turn = 0;
  ours = false;
  listening = true;
  if (current == BrainState::Ready) outbox.push_back(JsonLine("listen").done());
  hurry = true;
}

void PcLink::ask(uint32_t number, const int16_t* samples, size_t count, bool aloud) {
  std::lock_guard<std::mutex> hold(lock);
  listening = false;
  if (current != BrainState::Ready) {
    events.push_back({BrainEvent::Lost});
    return;
  }
  turn = number;
  announced = received = 0;
  ours = false;
  voiceTo = Voice::Wait;
  question = {samples, count, 0};
  outbox.push_back(JsonLine("ask")
                       .add("turn", static_cast<long>(number))
                       .add("samples", static_cast<long>(std::max<size_t>(count, kShortestQuestion)))
                       .add("voice", aloud)
                       .done());
}

void PcLink::cancel() {
  std::lock_guard<std::mutex> hold(lock);
  const bool told = listening || question.samples;
  question = {};
  turn = 0;
  ours = listening = false;
  if (told && current == BrainState::Ready) outbox.push_back(JsonLine("stop").done());
}

void PcLink::answer(const std::string& id, bool accepted) {
  std::lock_guard<std::mutex> hold(lock);
  outbox.push_back(JsonLine("answer").add("id", id).add("accepted", accepted).done());
}

bool PcLink::next(BrainEvent& out) {
  std::lock_guard<std::mutex> hold(lock);
  if (events.empty()) return false;
  out = events.front();
  events.pop_front();
  return true;
}

void PcLink::voice(Voice to) {
  std::lock_guard<std::mutex> hold(lock);
  voiceTo = to;
}

uint32_t PcLink::played() const {
  std::lock_guard<std::mutex> hold(lock);
  return playedNow();
}

PcLink::Status PcLink::status() const {
  constexpr uint32_t kInternal = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
  Status s;
  s.address = IPAddress(address.load()).toString().c_str();
  s.refusal = refusal;
  s.join = tookJoin;
  s.addressed = tookAddress;
  s.pc = tookPc;
  s.heap = heap_caps_get_free_size(kInternal);
  s.lowest = heap_caps_get_minimum_free_size(kInternal);
  s.stack = task ? uxTaskGetStackHighWaterMark(task) : 0;
  std::lock_guard<std::mutex> hold(lock);
  s.missing = missing;
  return s;
}

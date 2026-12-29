#include "link_message.h"

#include <cstring>
#include <fstream>
#include <map>
#include <sstream>

#include "check.h"

using Bytes = std::vector<uint8_t>;

/// The desktop's tests read the same file, so the two sides can't drift apart.
static std::map<std::string, Bytes> load() {
  std::map<std::string, Bytes> examples;
  std::ifstream file(FIXTURES "/link.txt");
  for (std::string line; std::getline(file, line);) {
    std::istringstream words(line);
    std::string name, hex;
    words >> name >> hex;
    for (size_t i = 0; i + 1 < hex.size(); i += 2) {
      examples[name].push_back(static_cast<uint8_t>(std::stoi(hex.substr(i, 2), nullptr, 16)));
    }
  }
  return examples;
}

/// How many frames `bytes` holds, or -1 if it breaks the reader.
static int frames(const Bytes& bytes) {
  LinkReader reader;
  int count = 0;
  for (uint8_t byte : bytes) count += reader.feed(byte);
  return reader.broken() ? -1 : count;
}

static Bytes raw(uint8_t kind, const Bytes& body, uint32_t length) {
  Bytes bytes = {uint8_t(length), uint8_t(length >> 8), uint8_t(length >> 16), uint8_t(length >> 24), kind};
  bytes.insert(bytes.end(), body.begin(), body.end());
  return bytes;
}

static bool parses(const char* text) {
  FlatJson json;
  return json.parse(text, std::strlen(text));
}

int main() {
  auto examples = load();
  CHECK(examples.size() == 17);

  // Every message from the PC.
  std::map<std::string, FlatJson> pc;
  for (const char* name : {"welcome", "accepted", "state", "say", "confirm", "closed", "note", "done", "pong"}) {
    LinkReader reader;
    bool whole = false;
    for (uint8_t byte : examples[name]) whole = reader.feed(byte);
    CHECK(whole && !reader.broken() && reader.frame().kind == kLinkJson);
    CHECK(pc[name].parse(reinterpret_cast<const char*>(reader.frame().body), reader.frame().size));
    CHECK(pc[name].text("type") == name);
  }
  CHECK(pc["welcome"].number("version", 0) == 1 && pc["welcome"].text("missing") == "stt,voice");
  CHECK(pc["state"].number("turn", 0) == 7 && pc["state"].text("state") == "working");
  CHECK(pc["say"].text("text") == "\"Caf\xC3\xA9\"\n\xF0\x9F\x98\x80 ok");
  CHECK(pc["say"].text("mood") == "happy" && pc["say"].number("samples", 0) == 24000);
  CHECK(pc["confirm"].text("message") == "Delete C:\\old?" && pc["confirm"].flag("whole"));
  CHECK(pc["done"].number("samples", -1) == -1 && pc["done"].text("none").empty() && !pc["done"].flag("none"));

  LinkReader sound;
  for (uint8_t byte : examples["sound"]) sound.feed(byte);
  CHECK(sound.frame().kind == kLinkSound && sound.frame().size == 4 && sound.frame().body[2] == 0xFF);

  // Every message to the PC.
  auto is = [&](const char* name, const JsonLine& line) {
    const std::string made = linkMessage(line.done());
    return Bytes(made.begin(), made.end()) == examples[name];
  };
  CHECK(is("hello", JsonLine("hello").add("version", 1L)));
  CHECK(is("ask", JsonLine("ask").add("turn", 7L).add("samples", 16000L).add("voice", true)));
  CHECK(is("listen", JsonLine("listen")));
  CHECK(is("stop", JsonLine("stop")));
  CHECK(is("answer", JsonLine("answer").add("id", std::string("c1")).add("accepted", false)));
  CHECK(is("played", JsonLine("played").add("turn", 7L).add("samples", 8000L)));
  CHECK(is("ping", JsonLine("ping")));
  CHECK(JsonLine("x").add("t", std::string("\"\\\n\x01")).done() == "{\"type\":\"x\",\"t\":\"\\\"\\\\\\n\\u0001\"}");
  uint8_t header[5];
  linkHeader(kLinkSound, 4, header);
  CHECK(std::memcmp(header, examples["sound"].data(), 5) == 0);

  // Two frames in a row, then things that are refused, some from the length alone.
  Bytes two = examples["ping"];
  two.insert(two.end(), examples["pong"].begin(), examples["pong"].end());
  CHECK(frames(two) == 2);
  CHECK(frames(raw(1, {}, 0)) == -1);
  CHECK(frames(raw(3, {1, 2}, 3)) == -1);
  CHECK(frames(raw(1, {}, 2050)) == -1);
  CHECK(frames(raw(2, {}, 4099)) == -1);
  CHECK(frames({0xFF, 0xFF, 0xFF, 0x7F}) == -1);
  CHECK(frames(raw(2, {1, 2, 3}, 4)) == -1);
  CHECK(frames(raw(2, {}, 1)) == -1);
  Bytes after = raw(3, {1}, 2);
  after.insert(after.end(), examples["ping"].begin(), examples["ping"].end());
  CHECK(frames(after) == -1);

  FlatJson json;
  const char* escapes = "{ \"a\" : \"\\u00e9\\ud83d\\ude00\\t\\/\" , \"b\":-5,\"c\":false }";
  CHECK(json.parse(escapes, std::strlen(escapes)));
  CHECK(json.text("a") == "\xC3\xA9\xF0\x9F\x98\x80\t/" && json.number("b", 0) == -5 && !json.flag("c"));
  CHECK(parses("{}"));
  for (const char* bad : {"", "[]", "{\"a\":{}}", "{\"a\":[1]}", "{\"a\":\"x", "{\"a\":\"\\u12\"}", "{\"a\":\"\\ud83d\"}",
                          "{\"a\":\"\\q\"}", "{\"a\":1,\"a\":2}", "{\"a\":1.5}", "{\"a\":null}", "{\"a\":1}x", "{\"a\":1,}",
                          "{\"a\" 1}", "{a:1}", "{\"a\":99999999999999999999}", "{\"a\":-}", "{\"a\":\"\n\"}"}) {
    CHECK(!parses(bad));
  }
  return failures ? 1 : 0;
}

#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

// What the watch and the PC say to each other. The PC's half is shared/watchLink.ts; both are tested
// against watch/tests/fixtures/link.txt. A frame is the length of what follows (4 bytes, little-endian),
// a kind (1 byte), and a body.

constexpr int kLinkPort = 47820;
constexpr long kLinkVersion = 1;
constexpr uint8_t kLinkJson = 1, kLinkSound = 2;
constexpr size_t kLinkMaxJson = 2048, kLinkMaxSound = 4096;

struct LinkFrame {
  uint8_t kind;
  const uint8_t* body;
  size_t size;
};

/// Puts frames together from the bytes that arrive. Once broken, the connection can only be closed.
class LinkReader {
 public:
  /// True when `byte` completed a frame, which stays valid until the next call.
  bool feed(uint8_t byte);
  bool broken() const { return broken_; }
  LinkFrame frame() const { return {kind_, body_.data(), body_.size()}; }

 private:
  uint32_t length_ = 0;
  int header_ = 0;  // how many of the first 5 bytes have arrived
  uint8_t kind_ = 0;
  std::vector<uint8_t> body_;
  bool broken_ = false;
};

/// Reads one JSON object that holds only strings, whole numbers, true and false.
class FlatJson {
 public:
  bool parse(const char* text, size_t size);
  /// Empty if there is no such text.
  std::string text(const char* key) const;
  long number(const char* key, long missing) const;
  bool flag(const char* key) const;

 private:
  enum class Kind { Text, Number, Flag };
  struct Value {
    std::string key;
    Kind kind;
    std::string text;
    long number;
  };
  const Value* find(const char* key, Kind kind) const;
  std::vector<Value> values_;
};

/// Writes one JSON object, beginning with its type.
class JsonLine {
 public:
  explicit JsonLine(const char* type);
  JsonLine& add(const char* key, const std::string& value);
  JsonLine& add(const char* key, long value);
  JsonLine& add(const char* key, bool value);
  // Otherwise text in quotes would quietly become `true`.
  JsonLine& add(const char* key, const char* value) { return add(key, std::string(value)); }
  std::string done() const { return text_ + "}"; }

 private:
  void name(const char* key);
  void quote(const std::string& value);
  std::string text_;
};

void linkHeader(uint8_t kind, size_t bodySize, uint8_t out[5]);
/// A whole frame around `json`.
std::string linkMessage(const std::string& json);

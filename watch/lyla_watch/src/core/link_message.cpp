#include "link_message.h"

#include <cstdio>

#include "utf8.h"

bool LinkReader::feed(uint8_t byte) {
  if (broken_) return false;
  if (header_ == 5 && body_.size() + 1 == length_) header_ = 0;  // the last frame was handed out
  if (header_ < 4) {
    if (header_ == 0) {
      length_ = 0;
      body_.clear();
    }
    length_ |= static_cast<uint32_t>(byte) << (8 * header_++);
    if (header_ == 4) broken_ = length_ == 0 || length_ > kLinkMaxSound + 1;
    return false;
  }
  if (header_ == 4) {
    kind_ = byte;
    header_++;
    const bool json = kind_ == kLinkJson && length_ > 1 && length_ <= kLinkMaxJson + 1;
    const bool sound = kind_ == kLinkSound && length_ > 1 && length_ % 2 == 1;
    broken_ = !json && !sound;
    return false;
  }
  body_.push_back(byte);
  return body_.size() + 1 == length_;
}

namespace {

/// Walks along the text; every step fails at the end rather than past it.
struct Cursor {
  const char* at;
  const char* end;

  void spaces() {
    while (at < end && (*at == ' ' || *at == '\t' || *at == '\n' || *at == '\r')) at++;
  }
  bool take(char c) {
    if (at == end || *at != c) return false;
    at++;
    return true;
  }
  bool word(const char* text) {
    while (*text) {
      if (!take(*text++)) return false;
    }
    return true;
  }
  bool hex4(uint32_t& out) {
    out = 0;
    for (int i = 0; i < 4; i++) {
      if (at == end) return false;
      const char c = *at++;
      const int digit = c >= '0' && c <= '9'   ? c - '0'
                        : c >= 'a' && c <= 'f' ? c - 'a' + 10
                        : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                               : -1;
      if (digit < 0) return false;
      out = out * 16 + static_cast<uint32_t>(digit);
    }
    return true;
  }
  bool escaped(std::string& out) {
    if (at == end) return false;
    switch (*at++) {
      case '"': out += '"'; return true;
      case '\\': out += '\\'; return true;
      case '/': out += '/'; return true;
      case 'b': out += '\b'; return true;
      case 'f': out += '\f'; return true;
      case 'n': out += '\n'; return true;
      case 'r': out += '\r'; return true;
      case 't': out += '\t'; return true;
      case 'u': break;
      default: return false;
    }
    uint32_t code, low;
    if (!hex4(code) || (code >= 0xDC00 && code < 0xE000)) return false;
    if (code >= 0xD800 && code < 0xDC00) {  // the first half of a character outside the first 65536
      if (!word("\\u") || !hex4(low) || low < 0xDC00 || low >= 0xE000) return false;
      code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
    }
    utf8Append(out, code);
    return true;
  }
  bool quoted(std::string& out) {
    if (!take('"')) return false;
    while (at < end) {
      const char c = *at++;
      if (c == '"') return true;
      if (static_cast<uint8_t>(c) < 0x20) return false;
      if (c != '\\') {
        out += c;
      } else if (!escaped(out)) {
        return false;
      }
    }
    return false;
  }
  bool whole(long& out) {
    const bool negative = take('-');
    if (at == end || *at < '0' || *at > '9') return false;
    long long value = 0;
    while (at < end && *at >= '0' && *at <= '9') {
      value = value * 10 + (*at++ - '0');
      if (value > INT32_MAX) return false;
    }
    out = static_cast<long>(negative ? -value : value);
    return true;
  }
};

}  // namespace

bool FlatJson::parse(const char* text, size_t size) {
  values_.clear();
  Cursor c{text, text + size};
  c.spaces();
  if (!c.take('{')) return false;
  c.spaces();
  if (!c.take('}')) {
    do {
      Value value{"", Kind::Flag, "", 0};
      c.spaces();
      if (!c.quoted(value.key)) return false;
      c.spaces();
      if (!c.take(':')) return false;
      c.spaces();
      if (c.at == c.end) return false;
      if (*c.at == '"') {
        value.kind = Kind::Text;
        if (!c.quoted(value.text)) return false;
      } else if (*c.at == 't' || *c.at == 'f') {
        value.number = *c.at == 't';
        if (!c.word(value.number ? "true" : "false")) return false;
      } else {
        value.kind = Kind::Number;
        if (!c.whole(value.number)) return false;
      }
      for (const Value& other : values_) {
        if (other.key == value.key) return false;
      }
      values_.push_back(std::move(value));
      c.spaces();
    } while (c.take(','));
    if (!c.take('}')) return false;
  }
  c.spaces();
  return c.at == c.end;
}

const FlatJson::Value* FlatJson::find(const char* key, Kind kind) const {
  for (const Value& value : values_) {
    if (value.key == key && value.kind == kind) return &value;
  }
  return nullptr;
}

std::string FlatJson::text(const char* key) const {
  const Value* value = find(key, Kind::Text);
  return value ? value->text : "";
}

long FlatJson::number(const char* key, long missing) const {
  const Value* value = find(key, Kind::Number);
  return value ? value->number : missing;
}

bool FlatJson::flag(const char* key) const {
  const Value* value = find(key, Kind::Flag);
  return value && value->number;
}

JsonLine::JsonLine(const char* type) : text_("{\"type\":") { quote(type); }

JsonLine& JsonLine::add(const char* key, const std::string& value) {
  name(key);
  quote(value);
  return *this;
}

JsonLine& JsonLine::add(const char* key, long value) {
  name(key);
  text_ += std::to_string(value);
  return *this;
}

JsonLine& JsonLine::add(const char* key, bool value) {
  name(key);
  text_ += value ? "true" : "false";
  return *this;
}

void JsonLine::name(const char* key) {
  text_ += ',';
  quote(key);
  text_ += ':';
}

void JsonLine::quote(const std::string& value) {
  text_ += '"';
  for (const char c : value) {
    if (c == '"' || c == '\\') {
      text_ += '\\';
      text_ += c;
    } else if (c == '\n') {
      text_ += "\\n";
    } else if (static_cast<uint8_t>(c) < 0x20) {
      char code[8];
      std::snprintf(code, sizeof code, "\\u%04x", c);
      text_ += code;
    } else {
      text_ += c;
    }
  }
  text_ += '"';
}

void linkHeader(uint8_t kind, size_t bodySize, uint8_t out[5]) {
  const uint32_t length = static_cast<uint32_t>(bodySize) + 1;
  for (int i = 0; i < 4; i++) out[i] = static_cast<uint8_t>(length >> (8 * i));
  out[4] = kind;
}

std::string linkMessage(const std::string& json) {
  uint8_t header[5];
  linkHeader(kLinkJson, json.size(), header);
  return std::string(reinterpret_cast<const char*>(header), sizeof header) + json;
}

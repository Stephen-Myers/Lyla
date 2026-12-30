#pragma once
#include <cstddef>
#include <cstdint>
#include <string>

#include "head_player.h"

/// What answers a question: the PC now, the internet itself in stage 5.
enum class BrainState { Off, Connecting, Ready };

class Brain {
 public:
  virtual ~Brain() = default;
  virtual BrainState state() const = 0;
  /// A question is being recorded: drops whatever was going on, and hurries to connect.
  virtual void listen() = 0;
  /// `samples` must stay valid until the turn is over. `voice` is false when she should only write.
  virtual void ask(uint32_t turn, const int16_t* samples, size_t count, bool voice) = 0;
  /// No question is coming after all.
  virtual void cancel() = 0;
  virtual void answer(const std::string& id, bool accepted) = 0;
};

struct BrainEvent {
  /// Sent: the whole question is on its way. Note: a problem, in words for the user. Lost: the
  /// connection is gone. Confirm, Closed and Lost belong to whatever turn is running.
  enum Kind { Sent, Say, Confirm, Closed, Note, Done, Lost } kind;
  uint32_t turn = 0;
  std::string text = {}, id = {};
  HeadMood mood = HeadMood::Neutral;
  bool whole = true;         // Confirm: `text` is all of it
  uint32_t at = 0, samples = 0;  // Say: where its sound begins in this turn's, and how long it is
};

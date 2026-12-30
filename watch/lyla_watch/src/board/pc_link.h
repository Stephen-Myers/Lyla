#pragma once
#include <string>

#include "../core/brain.h"
#include "../core/setup_line.h"

/// Lyla on the PC, over Wi-Fi. A task of its own does the talking, and hands her voice straight to the
/// speaker; call everything here from the main loop.
class PcLink : public Brain {
 public:
  void begin();
  /// Starts again with this. Without a Wi-Fi name or a pairing it stays off.
  void use(const WifiLogin& wifi, const PcPairing& pc);
  bool paired() const;
  /// Wi-Fi is on only while wanted. The watch may sleep once resting() is true.
  void want(bool on);
  bool resting() const;
  bool wifi() const;

  BrainState state() const override;
  void listen() override;
  void ask(uint32_t turn, const int16_t* samples, size_t count, bool voice) override;
  void cancel() override;
  void answer(const std::string& id, bool accepted) override;
  /// False when nothing new has happened.
  bool next(BrainEvent& out);

  /// Her voice waits until the speaker is ready for it (Play), or goes by unheard (Drop).
  enum class Voice { Wait, Play, Drop };
  void voice(Voice to);
  /// How much of this turn's sound has been heard, or has gone by.
  uint32_t played() const;

  /// For testing: the next time the radio goes on, this is remembered wrongly.
  enum class Memory { Nothing, Router, Address };
  void misremember(Memory what);

  struct Status {
    std::string address, missing;  // missing: "stt", "voice", both, or nothing
    size_t heap, lowest, stack;    // bytes of internal memory
    uint32_t join, addressed, pc;  // ms from switching the radio on to each step, or 0
    int refusal;                   // why the last try to join the Wi-Fi failed (wifi_err_reason_t), or 0
  };
  Status status() const;
};

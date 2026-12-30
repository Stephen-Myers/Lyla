#include "speech_end.h"

#include <functional>

#include "check.h"

using Heard = SpeechEnd::Heard;

/// Feeds 20 ms blocks whose loudness is `level(ms)`. Returns when it reached `wanted`, or -1 by `untilMs`.
static int when(Heard wanted, int untilMs, const std::function<float(int)>& level, uint32_t start = 0) {
  SpeechEnd ear;
  for (int ms = 0; ms < untilMs; ms += 20) {
    if (ear.update(level(ms), start + static_cast<uint32_t>(ms)) == wanted) return ms;
  }
  return -1;
}

/// A voice: loud for 180 ms, then a dip of 60 ms.
static float voice(int ms, float loud, float quiet) { return ms % 240 < 180 ? loud : quiet; }
/// Uneven, as real noise is.
static float noise(int ms, float level) { return level * (0.8f + 0.1f * static_cast<float>(ms / 20 * 7 % 5)); }
static bool near(int ms, int wanted) { return ms >= wanted - 40 && ms <= wanted + 40; }

int main() {
  // In a quiet room, talking from 0.5 s to about 2.5 s: the last loud block is at 2480.
  const auto quietRoom = [](int ms) { return ms >= 500 && ms < 2500 ? voice(ms, 0.03f, 0.001f) : noise(ms, 0.0005f); };
  CHECK(near(when(Heard::Finished, 6000, quietRoom), 2500 + 800));
  CHECK(when(Heard::Speaking, 6000, quietRoom) < 800);

  // Talking when the recording starts.
  CHECK(near(when(Heard::Finished, 6000, [](int ms) { return ms < 1900 ? voice(ms, 0.03f, 0.001f) : 0.0005f; }), 1840 + 800));  // the last loud block is at 1840

  // A pause to think, shorter than the end of a question.
  CHECK(when(Heard::Finished, 3500, [](int ms) {
          return ms < 1000 || (ms >= 1600 && ms < 3000) ? voice(ms, 0.03f, 0.001f) : 0.0005f;
        }) == -1);

  // The quietest talking measured on the watch in stage 1.
  CHECK(when(Heard::Finished, 6000, [](int ms) { return ms >= 500 && ms < 2500 ? voice(ms, 0.0067f, 0.001f) : noise(ms, 0.0005f); }) > 0);

  // A fan: alone it is nobody talking; over it, the end is still found.
  CHECK(near(when(Heard::Nothing, 9000, [](int ms) { return noise(ms, 0.01f); }), 6000));
  CHECK(when(Heard::Speaking, 9000, [](int ms) { return noise(ms, 0.01f); }) == -1);
  CHECK(near(when(Heard::Finished, 9000, [](int ms) { return noise(ms, 0.01f) + (ms >= 1000 && ms < 4000 ? voice(ms, 0.05f, 0) : 0); }), 4000 + 800));

  // A knock is not speech. Neither is silence, to the last bit.
  CHECK(when(Heard::Speaking, 5000, [](int ms) { return ms >= 1000 && ms < 1060 ? 0.2f : 0.0005f; }) == -1);
  CHECK(near(when(Heard::Nothing, 9000, [](int) { return 0.0f; }), 6000));

  // A long question, and one asked while the clock's counter starts again.
  CHECK(when(Heard::Finished, 60000, [](int ms) { return voice(ms, 0.03f, 0.001f); }) == -1);
  CHECK(near(when(Heard::Finished, 6000, quietRoom, 0xFFFFFFFFu - 1500), 2500 + 800));

  // Once over, it stays over.
  SpeechEnd ear;
  for (int ms = 0; ms < 6100; ms += 20) ear.update(0, static_cast<uint32_t>(ms));
  CHECK(ear.update(0.1f, 6200) == Heard::Nothing);
  return failures ? 1 : 0;
}

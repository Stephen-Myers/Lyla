#include "mouth.h"

#include <cmath>
#include <initializer_list>

#include "check.h"

static constexpr uint32_t kFrameMs = 66;

/// About four syllables a second between silence and `peak`, for `seconds`. Counts the shapes shown.
static void speak(Mouth& mouth, float peak, uint32_t& now, float seconds, int counts[4]) {
  for (const uint32_t end = now + static_cast<uint32_t>(seconds * 1000); now < end; now += kFrameMs) {
    const float wave = 0.5f - 0.5f * std::cos(now * 0.0251f);
    counts[mouth.shape(peak * wave * wave, now)]++;
  }
}

int main() {
  {  // silence_is_shut
    Mouth mouth;
    for (uint32_t now = 0; now < 3000; now += kFrameMs) CHECK(mouth.shape(0, now) == 0);
  }
  for (const float peak : {0.007f, 0.3f}) {  // quiet_and_loud_speech_both_move
    Mouth mouth;
    uint32_t now = 1000;
    int counts[4] = {};
    speak(mouth, peak, now, 5, counts);
    for (int count : counts) CHECK(count >= 5);
  }
  {  // quiet speech after loud: opens again within a couple of seconds
    Mouth mouth;
    uint32_t now = 0;
    int counts[4] = {};
    speak(mouth, 0.3f, now, 2, counts);
    speak(mouth, 0.03f, now, 3, counts);
    int later[4] = {};
    speak(mouth, 0.03f, now, 2, later);
    CHECK(later[2] + later[3] >= 4);
  }
  {  // background_noise_stays_shut
    Mouth mouth;
    for (uint32_t now = 0; now < 5000; now += kFrameMs) CHECK(mouth.shape(0.0005f, now) == 0);
  }
  for (const float noise : {0.001f, 0.005f, 0.05f}) {  // steady_noise_stays_shut: a fan, uneven as real ones are
    Mouth mouth;
    for (uint32_t now = 0, i = 0; now < 8000; now += kFrameMs, i++) {
      CHECK(mouth.shape(noise * (1 + 0.3f * std::sin(i * 1.7f)), now) == 0);
    }
  }
  {  // noise_after_speech_shuts: in a noisy room she talks, and closes her mouth in the pause
    Mouth mouth;
    uint32_t now = 0;
    int counts[4] = {};
    for (; now < 4000; now += kFrameMs) {
      const float wave = 0.5f - 0.5f * std::cos(now * 0.0251f);
      counts[mouth.shape(0.005f + 0.1f * wave * wave, now)]++;
    }
    for (int count : counts) CHECK(count >= 4);
    for (const uint32_t pause = now; now < pause + 8000; now += kFrameMs) {
      const int shape = mouth.shape(0.005f, now);
      if (now > pause + 200) CHECK(shape == 0);
    }
  }
  {  // no_flicker: a level hovering on any boundary
    for (int percent = 5; percent < 100; percent++) {
      Mouth mouth;
      mouth.shape(0.1f, 0);
      int changes = 0, last = -1;
      for (uint32_t now = kFrameMs, i = 0; now < 2000; now += kFrameMs, i++) {
        // Up and down by 2% each time.
        const int shape = mouth.shape(percent * 0.001f * (i % 2 ? 1.02f : 0.98f), now);
        if (last >= 0 && shape != last) changes++;
        last = shape;
      }
      CHECK(changes <= 10);
    }
  }
  {  // ends_shut
    Mouth mouth;
    uint32_t now = 0;
    int counts[4] = {};
    speak(mouth, 0.3f, now, 2, counts);
    mouth.shape(0, now);
    mouth.shape(0, now + 100);
    CHECK(mouth.shape(0, now + 200) == 0);
  }
  {  // reset forgets how loud it was
    Mouth mouth;
    mouth.shape(0.5f, 0);
    mouth.reset();
    mouth.shape(0.0005f, 100);
    CHECK(mouth.shape(0.02f, 166) == 3);
  }
  return failures != 0;
}

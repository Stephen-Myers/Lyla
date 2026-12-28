#include "audio_math.h"

#include <cmath>
#include <cstdlib>
#include <vector>

#include "check.h"

int main() {
  int16_t st[] = {100, 300, -32768, -32768, 32767, 32767}, mono[3];
  stereoToMono(st, 3, mono);
  CHECK(mono[0] == 200 && mono[1] == -32768 && mono[2] == 32767);
  int16_t back[6];
  monoToStereo(mono, 3, back);
  CHECK(back[0] == 200 && back[1] == 200 && back[2] == -32768 && back[5] == 32767);

  CHECK(loudness(nullptr, 0) == 0.0f);
  int16_t loud[] = {-32768, -32768};
  CHECK(loudness(loud, 2) <= 1.0f && loudness(loud, 2) > 0.99f);

  std::vector<int16_t> s(16000);
  sine(s.data(), s.size(), 440, 0.5f, 16000);
  CHECK(std::abs(loudness(s.data(), s.size()) - 0.3535f) < 0.01f);
  int crossings = 0;
  for (size_t i = 1; i < s.size(); i++) crossings += s[i - 1] < 0 && s[i] >= 0;
  CHECK(std::abs(crossings - 440) <= 1);

  // The microphone's slow drift goes; voices stay.
  const auto kept = [](int hz) {
    std::vector<int16_t> wave(32000);
    sine(wave.data(), wave.size(), hz, 0.5f, 16000);
    for (auto& v : wave) v += 1000;
    LowCut cut;
    // In blocks, as the recorder does it.
    for (size_t at = 0; at < wave.size(); at += 320) cut.run(wave.data() + at, 320);
    return loudness(wave.data() + 16000, 16000) / 0.3535f;
  };
  CHECK(kept(5) < 0.01f);
  CHECK(kept(200) > 0.8f && kept(200) < 1.01f);
  CHECK(kept(1000) > 0.95f && kept(1000) < 1.01f);

  // A full swing would overshoot 16 bits: it must stop at the limit, not wrap round.
  std::vector<int16_t> swing(200, -32768);
  swing.insert(swing.end(), 200, 32767);
  LowCut cut;
  cut.run(swing.data(), swing.size());
  CHECK(swing[0] == 0);
  CHECK(swing[200] == 32767);
  return failures != 0;
}

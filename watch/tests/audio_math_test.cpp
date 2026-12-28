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
  return failures != 0;
}

#include "sound_ring.h"

#include <algorithm>

size_t SoundRing::write(const int16_t* in, size_t count) {
  count = std::min(count, capacity_ - held_);
  const size_t to = (at_ + held_) % std::max<size_t>(capacity_, 1);
  const size_t first = std::min(count, capacity_ - to);
  std::copy_n(in, first, storage_ + to);
  std::copy_n(in + first, count - first, storage_);
  held_ += count;
  return count;
}

size_t SoundRing::read(int16_t* out, size_t count) {
  count = std::min(count, held_);
  const size_t first = std::min(count, capacity_ - at_);
  std::copy_n(storage_ + at_, first, out);
  std::copy_n(storage_, count - first, out + first);
  at_ = (at_ + count) % std::max<size_t>(capacity_, 1);
  held_ -= count;
  return count;
}

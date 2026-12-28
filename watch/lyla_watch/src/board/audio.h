#pragma once
#include <cstddef>
#include <cstdint>

constexpr int AUDIO_RATE = 16000;

enum class AudioState { Idle, Recording, Playing };

/// Speaker and microphones, moved by a task of their own so drawing never causes gaps.
bool audioBegin();
AudioState audioState();
/// Records mono sound until stopped or `maxSamples` is reached. False if busy or not working.
bool recordStart(size_t maxSamples);
void recordStop();
/// What the last recording holds. Valid until the next recordStart.
const int16_t* recorded(size_t& count);
/// `mono` must stay valid until playing ends. False if busy, empty or not working.
bool playStart(const int16_t* mono, size_t count);
/// Stops recording or playing at once.
void audioStop();
/// Shuts the sound chips' clock down for sleep, and starts them again.
void audioSetAwake(bool awake);

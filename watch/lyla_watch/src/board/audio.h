#pragma once
#include <cstddef>
#include <cstdint>

constexpr int AUDIO_RATE = 16000;

enum class AudioState { Idle, Recording, Playing };

/// Speaker and microphones, moved by a task of their own so drawing never causes gaps. One can
/// work without the other. Call everything here from the main loop.
void audioBegin();
bool speakerReady();
bool microphoneReady();
/// Powers the microphone down once a recording has ended. Call it every loop.
void audioPoll();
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
/// Stops the sound hardware for sleep, and starts it again. Only while Idle.
void audioSetAwake(bool awake);

#pragma once
#include <cstddef>
#include <cstdint>

#include "../core/speech_end.h"

constexpr int AUDIO_RATE = 16000;

enum class AudioState { Idle, Recording, Playing };

/// Speaker and microphones, moved by a task of their own so drawing never causes gaps. One can
/// work without the other. Call everything here from the main loop, except streamWrite and streamGo.
void audioBegin();
bool speakerReady();
bool microphoneReady();
/// Powers the microphone down once a recording has ended. Call it every loop.
void audioPoll();
AudioState audioState();
/// Records mono sound until stopped or `maxSamples` is reached. False if busy or not working.
bool recordStart(size_t maxSamples);
void recordStop();
/// Whether somebody is talking in the recording now running, or has finished.
SpeechEnd::Heard recordHeard();
/// What the last recording holds. Valid until the next recordStart.
const int16_t* recorded(size_t& count);
/// Always at full volume. `mono` must stay valid until playing ends. False if busy, empty or not working.
bool playStart(const int16_t* mono, size_t count);

/// Plays sound that is still arriving, silent whenever there is none yet. The state stays Playing
/// until audioStop(). False if busy or not working.
bool streamStart();
/// From any task. Returns how much fitted; 0 when nothing is streaming.
size_t streamWrite(const int16_t* mono, size_t count);
/// The end of a sentence: play what there is, however little.
void streamGo();
/// How much of what was written has been heard since streamStart. Keeps its value afterwards.
uint32_t streamPlayed();
/// How loud streams play, 0 to 100.
void audioVolume(int percent);

/// How loud the sound now playing is, as loudness() measures it; 0 when nothing plays.
float audioLevel();
/// Stops recording or playing at once.
void audioStop();
/// Powers the sound hardware down for sleep, and up again. Only while Idle. False if the speaker
/// chip did not confirm it.
bool audioSetAwake(bool awake);

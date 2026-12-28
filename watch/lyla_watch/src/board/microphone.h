#pragma once
/// Starts the ES7210 microphone chip at 16 kHz, 16-bit. I2S must already be running, for its clock.
bool microphoneBegin();
/// Powers it down until the next microphoneBegin.
void microphoneSleep();

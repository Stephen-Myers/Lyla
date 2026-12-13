import { useEffect } from 'react';
import type { AssistantSnapshot, ListenCommand } from '@shared/types';
import { createSpeechGate, thresholdDb } from '../../../ai/speech/gate';
import { closeMic, openMic } from './useMicrophone';

const READ_MS = 50;

/**
 * Hands-free listening: while `handsFree` is set, the mic stays open locally and a loudness
 * gate starts and ends recordings. Nothing is sent until the gate hears speech.
 */
export function useHandsFree(handsFree: AssistantSnapshot['handsFree']) {
  const deviceId = handsFree?.deviceId ?? null;
  const sensitivity = handsFree?.sensitivity;
  const on = handsFree !== null;

  useEffect(() => {
    const api = window.lyla;
    if (!on || !api) return;
    let stopped = false;
    let paused = false; // push-to-talk is recording
    let stream: MediaStream | null = null;
    let audio: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let recorder: MediaRecorder | null = null;
    let chunks: Blob[] = [];
    let startedAt = 0;
    const gate = createSpeechGate();
    const threshold = thresholdDb(sensitivity ?? 0.55);

    /** Stops the current recording; `send` decides whether its audio goes to LYLA. */
    const finish = (send: boolean) => {
      const rec = recorder;
      recorder = null;
      if (!rec || rec.state === 'inactive') return;
      const taken = chunks;
      chunks = [];
      const durationMs = Date.now() - startedAt;
      rec.onstop = async () => {
        if (!send) return;
        const mimeType = rec.mimeType || 'audio/webm';
        const blob = new Blob(taken, { type: mimeType });
        void api.voiceClip({ bytes: new Uint8Array(await blob.arrayBuffer()), mimeType, durationMs });
      };
      rec.stop();
    };

    const begin = (s: MediaStream) => {
      try {
        recorder = new MediaRecorder(s, { mimeType: 'audio/webm;codecs=opus' });
      } catch {
        recorder = null;
        return;
      }
      chunks = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      startedAt = Date.now();
      recorder.start();
      api.voiceSpeech('start');
    };

    const offListen = api.onVoiceListen((command: ListenCommand) => {
      if (command.action === 'start') {
        // Push-to-talk takes over: drop what hands-free had and wait until it's done.
        finish(false);
        gate.reset();
        paused = true;
      } else {
        paused = false;
        gate.reset();
      }
    });

    openMic(deviceId)
      .then((s) => {
        if (stopped) return closeMic(s);
        stream = s;
        // Ends on its own if the mic disappears; the snapshot turning off closes it otherwise.
        audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(s).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        timer = setInterval(() => {
          if (paused) return;
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const v of samples) sum += v * v;
          const rms = Math.sqrt(sum / samples.length);
          const db = rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
          const event = gate.push(db, threshold, Date.now());
          if (event === 'start') begin(s);
          else if (event === 'end') finish(true);
          else if (event === 'drop') {
            finish(false);
            api.voiceSpeech('drop');
          }
        }, READ_MS);
      })
      .catch((error: unknown) => {
        if (!stopped) void api.voiceClip({ error: error instanceof Error ? error.message : String(error) });
      });

    return () => {
      stopped = true;
      offListen();
      clearInterval(timer);
      const wasRecording = recorder !== null;
      finish(false);
      if (wasRecording) api.voiceSpeech('drop');
      void audio?.close();
      if (stream) closeMic(stream);
    };
  }, [on, deviceId, sensitivity]);
}

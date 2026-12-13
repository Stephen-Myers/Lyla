import { useEffect, useState } from 'react';
import type { AssistantSnapshot } from '@shared/types';
import { thresholdDb } from '../../../ai/speech/gate';
import { createHandsFree, type RecorderLike } from '../../../ai/speech/handsFree';
import { closeMic, isPushToTalkActive, onPushToTalk, openMic } from './useMicrophone';

const READ_MS = 50;

/**
 * Hands-free listening: while `handsFree` is set, the mic stays open locally and a loudness
 * gate starts and ends recordings. Nothing is sent until the gate hears speech.
 */
export function useHandsFree(handsFree: AssistantSnapshot['handsFree']) {
  const deviceId = handsFree?.deviceId ?? null;
  const sensitivity = handsFree?.sensitivity;
  const on = handsFree !== null;
  // Bumped when the mic goes away or devices change, to reopen it.
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    const api = window.lyla;
    if (!on || !api) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let audio: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let dead = false;
    const threshold = thresholdDb(sensitivity ?? 0.55);

    const hf = createHandsFree(
      {
        makeRecorder: () => {
          if (!stream) return null;
          try {
            // MediaRecorder's event types are wider than the fake the tests use.
            return new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' }) as unknown as RecorderLike;
          } catch {
            return null;
          }
        },
        speechStart: () => api.voiceSpeech('start'),
        speechDrop: () => api.voiceSpeech('drop'),
        sendClip: (clip) => void api.voiceClip(clip),
        now: () => Date.now(),
      },
      isPushToTalkActive(),
    );
    const offPtt = onPushToTalk((active) => hf.pause(active));

    const reopen = () => {
      if (!stopped) setEpoch((n) => n + 1);
    };
    // A headset coming back, or Windows switching the default mic: start over on the new one.
    const onDevices = () => {
      if (dead || deviceId === null) reopen();
    };
    navigator.mediaDevices.addEventListener('devicechange', onDevices);

    openMic(deviceId)
      .then((s) => {
        if (stopped) return closeMic(s);
        stream = s;
        for (const track of s.getAudioTracks()) {
          track.addEventListener('ended', () => {
            dead = true;
            hf.dispose();
            clearInterval(timer);
            void api.voiceClip({ error: "the microphone stopped; hands-free will pick it up again when it's back", source: 'hands-free' });
          });
        }
        audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(s).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const v of samples) sum += v * v;
          const rms = Math.sqrt(sum / samples.length);
          hf.level(rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100, threshold);
        }, READ_MS);
      })
      .catch((error: unknown) => {
        if (stopped) return;
        dead = true;
        void api.voiceClip({ error: error instanceof Error ? error.message : String(error), source: 'hands-free' });
      });

    return () => {
      stopped = true;
      offPtt();
      navigator.mediaDevices.removeEventListener('devicechange', onDevices);
      clearInterval(timer);
      hf.dispose();
      void audio?.close();
      if (stream) closeMic(stream);
    };
  }, [on, deviceId, sensitivity, epoch]);
}

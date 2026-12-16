import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  avatarFraming,
  frameIntervalMs,
  isAvatarCue,
  isVrmFile,
  levelAt,
  loudnessLevels,
  moodFromText,
  stateMood,
} from '../shared/avatar';
import { keepBottomRight, overlaySize } from '../electron/main/companionRules';
import { avatarStamp, installAvatarFile, readAvatarModel } from '../electron/main/avatarFile';

describe('moodFromText', () => {
  it.each([
    ['[laughs] That was great.', 'happy'],
    ['Well [sighs] okay', 'sad'],
    ['[Whispers] a secret', 'relaxed'],
    ['[laughs softly] fine', 'happy'],
    ['[pause] [gasps] what', 'surprised'],
    ['[long pause] Hmm', null],
    ['[sarcastic] sure', null],
    ['no tags here', null],
    ['[constructor] hi', null],
  ])('%s → %s', (text, mood) => expect(moodFromText(text)).toBe(mood));
});

describe('avatar rules', () => {
  it('stateMood', () => {
    expect(stateMood('celebrating')).toBe('happy');
    expect(stateMood('amused')).toBe('happy');
    expect(stateMood('error')).toBe('sad');
    expect(stateMood('idle')).toBeNull();
  });

  it('loudnessLevels: RMS per frame, loudest = 1', () => {
    const s = new Float32Array(200);
    s.fill(0.5, 0, 100);
    s.fill(0.25, 100, 150);
    expect(loudnessLevels(s, 1000, 50)).toEqual([1, 1, 0.5, 0]);
    expect(loudnessLevels(new Float32Array(100), 1000, 50)).toEqual([0, 0]);
  });

  it('levelAt', () => {
    expect(levelAt([0.2, 0.8], 50, 60)).toBe(0.8);
    expect(levelAt([0.2, 0.8], 50, 100)).toBe(0);
    expect(levelAt([0.2, 0.8], 50, -1)).toBe(0);
  });

  it('frameIntervalMs', () => {
    expect(frameIntervalMs('idle')).toBe(100);
    expect(frameIntervalMs('speaking')).toBeCloseTo(33.33, 1);
    expect(frameIntervalMs('listening')).toBeCloseTo(33.33, 1);
  });

  it('isVrmFile', () => {
    expect(isVrmFile(new TextEncoder().encode('glTF\x02\x00'))).toBe(true);
    expect(isVrmFile(new TextEncoder().encode('PK\x03\x04'))).toBe(false);
    expect(isVrmFile(new Uint8Array())).toBe(false);
  });

  it('isAvatarCue', () => {
    expect(isAvatarCue({ levels: [0, 1], frameMs: 33, atMs: 0, mood: 'happy' })).toBe(true);
    expect(isAvatarCue({ levels: [0, 1], frameMs: 33, atMs: 0, mood: null })).toBe(true);
    expect(isAvatarCue({ levels: ['x'], frameMs: 33, atMs: 0, mood: null })).toBe(false);
    expect(isAvatarCue({ levels: new Array(3001).fill(0), frameMs: 33, atMs: 0, mood: null })).toBe(false);
    expect(isAvatarCue({ levels: [], frameMs: 0, atMs: 0, mood: null })).toBe(false);
    expect(isAvatarCue({ levels: [], frameMs: 33, atMs: 0, mood: 'smug' })).toBe(false);
    expect(isAvatarCue({ levels: [], frameMs: 33, atMs: 0, mood: 'toString' })).toBe(false);
    expect(isAvatarCue(null)).toBe(false);
  });

  it('overlay size and anchoring', () => {
    const orb = overlaySize({ avatar: 'orb', avatarWidth: 180, avatarHeight: 260 });
    const vrm = overlaySize({ avatar: 'vrm', avatarWidth: 180, avatarHeight: 260 });
    expect(orb).toEqual({ width: 340, height: 260 });
    expect(vrm).toEqual({ width: 360, height: 480 });
    expect(overlaySize({ avatar: 'vrm', avatarWidth: 400, avatarHeight: 600 })).toEqual({ width: 580, height: 820 });
    expect(keepBottomRight({ x: 1000, y: 700 }, orb, vrm)).toEqual({ x: 980, y: 480 });
  });
});

describe('installAvatarFile', () => {
  let dir: string;
  let src: string;
  let dest: string;
  const write = (file: string, text: string) => fs.writeFileSync(file, text, 'latin1');
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-avatar-'));
    src = path.join(dir, 'pick.vrm');
    dest = path.join(dir, 'avatar', 'avatar.vrm');
  });

  it('copies a VRM and stamps it', () => {
    write(src, 'glTF....');
    expect(installAvatarFile(src, dest)).toEqual({ ok: true });
    expect(Buffer.from(readAvatarModel(dest)!).toString()).toBe('glTF....');
    expect(avatarStamp(dest)).toBeTypeOf('number');
  });

  it('refuses a non-VRM and keeps the current model', () => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    write(dest, 'glTFold');
    write(src, 'PK\x03\x04');
    expect(installAvatarFile(src, dest)).toEqual({
      ok: false,
      message: "That file isn't a VRM model. In VRoid Studio use Export → Export as VRM.",
    });
    expect(Buffer.from(readAvatarModel(dest)!).toString()).toBe('glTFold');
  });

  it('refuses a file over the limit', () => {
    write(src, 'glTF....');
    expect(installAvatarFile(src, dest, 4)).toEqual({ ok: false, message: 'That model is over 200 MB.' });
  });

  it('reads nothing when there is no model', () => {
    expect(readAvatarModel(dest)).toBeNull();
    expect(avatarStamp(dest)).toBeNull();
  });
});

describe('avatarFraming', () => {
  it('keeps a framing inside the slider ranges', () => {
    expect(avatarFraming({ offsetX: 10, offsetY: -20, zoom: 80, width: 200, height: 300 })).toEqual({
      offsetX: 10,
      offsetY: -20,
      zoom: 80,
      width: 200,
      height: 300,
    });
    expect(avatarFraming({ offsetX: 999, offsetY: -999, zoom: 1, width: 5000, height: 200.4 })).toEqual({
      offsetX: 50,
      offsetY: -100,
      zoom: 30,
      width: 600,
      height: 200,
    });
  });

  it('rejects anything that is not a framing', () => {
    expect(avatarFraming(null)).toBeNull();
    expect(avatarFraming({ offsetX: 0, offsetY: 0 })).toBeNull();
    expect(avatarFraming({ offsetX: 0, offsetY: NaN, zoom: 100, width: 180, height: 260 })).toBeNull();
  });
});

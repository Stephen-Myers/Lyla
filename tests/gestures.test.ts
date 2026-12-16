import { describe, expect, it } from 'vitest';
import { gestureFromText, isAvatarCue } from '../shared/avatar';
import { applyArms, ARM_DOWN_RAD, basePose, bodyMode, GESTURE_MS, thinkingSince, withGesture } from '../src/ui/gestures';

describe('choosing a gesture from what she says', () => {
  it('waves hello and goodbye', () => {
    expect(gestureFromText('Hey Stephen! Good to see you.')).toBe('wave');
    expect(gestureFromText('"Good morning!"')).toBe('wave');
    expect(gestureFromText('See you later.')).toBe('wave');
    expect(gestureFromText('Hi-fi speakers are great.')).toBeNull();
  });

  it('nods yes, shakes no, shrugs at not knowing, cheers', () => {
    expect(gestureFromText('Yeah, that works.')).toBe('nod');
    expect(gestureFromText('Sure thing.')).toBe('nod');
    expect(gestureFromText('No, that one is vaulted.')).toBe('shake');
    expect(gestureFromText('No problem!')).toBeNull();
    expect(gestureFromText("Honestly, I don't know.")).toBe('shrug');
    expect(gestureFromText("Let's go! You got it.")).toBe('cheer');
    expect(gestureFromText('The Venato build uses Galvanized mods.')).toBeNull();
  });

  it('follows a gesture tag first', () => {
    expect(gestureFromText('[nods] Exactly.')).toBe('nod');
    expect(gestureFromText('[laughs] Hey there!')).toBe('wave');
  });

  it('carries the gesture in a cue, and refuses unknown ones', () => {
    const cue = { levels: [0, 1], frameMs: 33, atMs: 0, mood: null };
    expect(isAvatarCue({ ...cue, gesture: 'wave' })).toBe(true);
    expect(isAvatarCue({ ...cue, gesture: null })).toBe(true);
    expect(isAvatarCue(cue)).toBe(true);
    expect(isAvatarCue({ ...cue, gesture: 'dab' })).toBe(false);
  });
});

describe('poses', () => {
  it('every gesture starts and ends at rest, so it blends in and out without a jump', () => {
    for (const name of Object.keys(GESTURE_MS) as Array<keyof typeof GESTURE_MS>) {
      for (const p of [0, 1]) {
        const rest = basePose('idle', 0, 0);
        const flat = (b: typeof rest) => [b.nod, b.shake, b.tilt, ...Object.values(b.left), ...Object.values(b.right)];
        const blended = flat(withGesture(rest, name, p));
        const drift = flat(rest).reduce((sum, v, i) => sum + Math.abs(v - blended[i]!), 0);
        expect(drift, `${name} at ${p}`).toBeLessThan(1e-6);
      }
    }
  });

  it('leaves her arms alone for a nod or a shake', () => {
    const talking = basePose('speaking', 0.8, 2);
    expect(withGesture(talking, 'nod', 0.25).left).toEqual(talking.left);
    expect(withGesture(talking, 'nod', 0.25).nod).toBeGreaterThan(0.1);
  });

  it('sets the arm bones with the right sign for each side and VRM version', () => {
    const set: Record<string, number[]> = {};
    const bone = (name: string) => ({ rotation: { set: (x: number, y: number, z: number) => void (set[name] = [x, y, z]) } });
    const rest = basePose('idle', 0, 0);
    applyArms(bone, { ...rest, right: { raise: 0, forward: 0.3, bend: 1, sway: 0, shrug: 0, twist: 0 } }, { left: -1, right: 1 }, 1);
    expect(set.rightUpperArm).toEqual([-0.3, 0, ARM_DOWN_RAD]);
    expect(set.rightLowerArm).toEqual([0, 1, -0]);
    applyArms(bone, { ...rest, right: { raise: 0, forward: 0.3, bend: 1, sway: 0, shrug: 0, twist: 0 } }, { left: 1, right: -1 }, -1);
    // A VRM 0 model faces the other way: every axis flips, and the forearm still bends toward the viewer.
    expect(set.rightUpperArm).toEqual([0.3, 0, -ARM_DOWN_RAD]);
    expect(set.rightLowerArm).toEqual([0, 1, 0]);
  });
});

describe('the thinking pose', () => {
  it('waits 5 seconds, holds through tool work, and ends when she speaks', () => {
    let since: number | null = null;
    const at = (state: Parameters<typeof thinkingSince>[1], now: number) => {
      since = thinkingSince(since, state, now);
      return bodyMode(state, since, now);
    };
    expect(at('listening', 0)).toBe('idle');
    expect(at('thinking', 1000)).toBe('idle');
    expect(at('working', 4000)).toBe('idle');
    expect(at('thinking', 5999)).toBe('idle');
    expect(at('thinking', 6000)).toBe('thinking');
    expect(at('working', 9000)).toBe('thinking');
    expect(at('speaking', 9500)).toBe('speaking');
    // A new question starts the wait again.
    expect(at('thinking', 12000)).toBe('idle');
  });
});

describe('the wave', () => {
  it('turns her palm toward the viewer at the wrist, and lets it go after', () => {
    const rest = basePose('idle', 0, 0);
    expect(withGesture(rest, 'wave', 0.5).right.twist).toBeCloseTo(1.4);
    expect(withGesture(rest, 'wave', 1).right.twist).toBeCloseTo(0);
    const set: Record<string, number[]> = {};
    const bone = (name: string) => ({ rotation: { set: (x: number, y: number, z: number) => void (set[name] = [x, y, z]) } });
    applyArms(bone, withGesture(rest, 'wave', 0.5), { left: -1, right: 1 }, 1);
    expect(set.rightHand![0]).toBeCloseTo(-1.4);
  });
});

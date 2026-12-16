import type { AssistantState } from '@shared/types';
import type { Gesture } from '@shared/avatar';

/** How far her arms hang down from the T-pose. */
export const ARM_DOWN_RAD = 1.2;
/** A positive twist turns a raised palm toward the viewer with this sign (measured on Marilyn.vrm: palm from facing her right to facing forward). */
const TWIST_SIGN = -1;

/**
 * One arm, in radians, the same for either side and either VRM version: raise lifts it out to the side,
 * forward swings it toward the viewer, bend folds the forearm up in front, sway moves the forearm side to side,
 * shrug lifts the shoulder, twist turns the hand at the wrist.
 */
export interface ArmPose {
  raise: number;
  forward: number;
  bend: number;
  sway: number;
  shrug: number;
  twist: number;
}

/** Arms plus head: nod tips it forward, shake turns it, tilt leans it. */
export interface BodyPose {
  left: ArmPose;
  right: ArmPose;
  nod: number;
  shake: number;
  tilt: number;
}

export const GESTURE_MS: Record<Gesture, number> = { wave: 2000, nod: 900, shake: 1000, shrug: 1400, cheer: 1600 };

const arm = (p: Partial<ArmPose> = {}): ArmPose => ({ raise: 0, forward: 0, bend: 0, sway: 0, shrug: 0, twist: 0, ...p });
const pose = (p: Partial<BodyPose> = {}): BodyPose => ({ left: arm(), right: arm(), nod: 0, shake: 0, tilt: 0, ...p });
const smooth = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};
/** 0 → 1 → 0 across a gesture: in over the first `rise` of it, out over the last `fall`. */
const envelope = (p: number, rise: number, fall: number) => smooth(p / rise) * smooth((1 - p) / fall);

/** Her hand goes to her chin only once an answer has taken this long. */
export const PONDER_AFTER_MS = 5000;

export type BodyMode = 'idle' | 'speaking' | 'thinking';

/** When this stretch of thinking began; thinking and tool work count as one, so a search halfway doesn't restart it. */
export function thinkingSince(since: number | null, state: AssistantState, now: number): number | null {
  return state === 'thinking' || state === 'working' ? (since ?? now) : null;
}

/** Talking while she speaks; the thinking pose from 5 s into a wait until she starts to answer; resting otherwise. */
export function bodyMode(state: AssistantState, since: number | null, now: number): BodyMode {
  if (state === 'speaking') return 'speaking';
  return since !== null && now - since >= PONDER_AFTER_MS ? 'thinking' : 'idle';
}

/** Resting, talking or thinking. `level` is how loud her voice is right now (0–1), `t` seconds. */
export function basePose(mode: BodyMode, level: number, t: number): BodyPose {
  const breath = Math.sin((t * 2 * Math.PI) / 4);
  if (mode === 'speaking') {
    // Hands move with her voice, the two sides out of step so it doesn't look mechanical.
    const l = 0.5 + 0.5 * Math.sin(t * 2.1);
    const r = 0.5 + 0.5 * Math.sin(t * 1.7 + 2);
    return pose({
      left: arm({ raise: 0.1, forward: 0.15, bend: 0.5 + level * 0.6 * l, sway: 0.1 * l }),
      right: arm({ raise: 0.1, forward: 0.15, bend: 0.5 + level * 0.6 * r, sway: 0.1 * r }),
    });
  }
  if (mode === 'thinking') {
    return pose({ left: arm({ bend: 0.4 }), right: arm({ raise: 0.15, forward: 0.45, bend: 2.2, sway: -0.3 }), tilt: 0.06 });
  }
  return pose({ left: arm({ raise: 0.05 + 0.02 * breath, bend: 0.2 }), right: arm({ raise: 0.05 + 0.02 * breath, bend: 0.2 }) });
}

type Head = Pick<BodyPose, 'nod' | 'shake' | 'tilt'>;
const head = (h: Partial<Head> = {}): Head => ({ nod: 0, shake: 0, tilt: 0, ...h });

/**
 * A gesture `p` of the way through (0–1). `arms` (null: leave them be) cover the resting arms by `weight`;
 * `head` adds to the resting head, also by `weight`.
 */
export function gesturePose(gesture: Gesture, p: number): { arms: Pick<BodyPose, 'left' | 'right'> | null; head: Head; weight: number } {
  switch (gesture) {
    case 'wave': {
      const wave = Math.sin(p * Math.PI * 2 * 4);
      // Upper arm out to the side, forearm straight up, palm turned to the viewer, swinging side to side.
      return {
        arms: { right: arm({ raise: 0.8, forward: 0.35, bend: 0.2, sway: 1.6 + 0.3 * wave, twist: 1.4 }), left: arm({ bend: 0.2 }) },
        head: head({ tilt: 0.05 }),
        weight: envelope(p, 0.2, 0.25),
      };
    }
    case 'nod':
      return { arms: null, head: head({ nod: 0.16 * Math.sin(p * Math.PI * 2) ** 2 }), weight: 1 };
    case 'shake':
      return { arms: null, head: head({ shake: 0.22 * Math.sin(p * Math.PI * 2 * 2.5) }), weight: envelope(p, 0.15, 0.3) };
    case 'shrug': {
      const side = arm({ raise: 0.15, forward: 0.2, bend: 0.9, sway: -0.5, shrug: 0.25 });
      return { arms: { left: side, right: side }, head: head({ tilt: 0.1 }), weight: envelope(p, 0.25, 0.35) };
    }
    case 'cheer': {
      const bounce = 0.1 * Math.abs(Math.sin(p * Math.PI * 4));
      const up = arm({ raise: 1.95 + bounce, bend: 0.5 });
      return { arms: { left: up, right: up }, head: head({ nod: -0.05 }), weight: envelope(p, 0.15, 0.3) };
    }
  }
}

/** The resting pose with a gesture `p` of the way through laid over it. */
export function withGesture(base: BodyPose, gesture: Gesture, p: number): BodyPose {
  const g = gesturePose(gesture, p);
  return {
    left: g.arms ? mixArm(base.left, g.arms.left, g.weight) : base.left,
    right: g.arms ? mixArm(base.right, g.arms.right, g.weight) : base.right,
    nod: base.nod + g.head.nod * g.weight,
    shake: base.shake + g.head.shake * g.weight,
    tilt: base.tilt + g.head.tilt * g.weight,
  };
}

const mixArm = (a: ArmPose, b: ArmPose, w: number): ArmPose => ({
  raise: a.raise + (b.raise - a.raise) * w,
  forward: a.forward + (b.forward - a.forward) * w,
  bend: a.bend + (b.bend - a.bend) * w,
  sway: a.sway + (b.sway - a.sway) * w,
  shrug: a.shrug + (b.shrug - a.shrug) * w,
  twist: a.twist + (b.twist - a.twist) * w,
});

/** `w` of the way from a to b. */
export function mixPose(a: BodyPose, b: BodyPose, w: number): BodyPose {
  return {
    left: mixArm(a.left, b.left, w),
    right: mixArm(a.right, b.right, w),
    nod: a.nod + (b.nod - a.nod) * w,
    shake: a.shake + (b.shake - a.shake) * w,
    tilt: a.tilt + (b.tilt - a.tilt) * w,
  };
}

type Rotatable = { rotation: { set(x: number, y: number, z: number): unknown } };
type BoneName = `${'left' | 'right'}${'UpperArm' | 'LowerArm' | 'Shoulder' | 'Hand'}`;

/**
 * Sets the arm bones. `side` is +1 when that arm lies along the model's −X in its T-pose, −1 along +X;
 * `facing` is +1 when the model faces its +Z. Both differ between VRM 0 and 1, and every axis follows from them.
 */
export function applyArms(bone: (name: BoneName) => Rotatable | null, p: BodyPose, side: { left: number; right: number }, facing: number): void {
  for (const which of ['left', 'right'] as const) {
    const s = side[which];
    const a = p[which];
    bone(`${which}UpperArm`)?.rotation.set(-facing * a.forward, 0, s * (ARM_DOWN_RAD - a.raise));
    bone(`${which}LowerArm`)?.rotation.set(0, s * facing * a.bend, -s * a.sway);
    bone(`${which}Shoulder`)?.rotation.set(0, 0, -s * a.shrug);
    // Turning about the hand's own long axis; mirrored arms twist the same way, so only facing flips it.
    bone(`${which}Hand`)?.rotation.set(TWIST_SIGN * facing * a.twist, 0, 0);
  }
}

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import type { AssistantState } from '@shared/types';
import { frameIntervalMs, levelAt, stateMood, type AvatarCue, type AvatarFraming, type Gesture, type Mood } from '@shared/avatar';
import { applyArms, ARM_DOWN_RAD, basePose, bodyMode, GESTURE_MS, mixPose, thinkingSince, withGesture } from '../gestures';

const MOODS: Mood[] = ['happy', 'sad', 'angry', 'surprised', 'relaxed'];
const BLINK_MS = 180;
const MOOD_EASE_S = 0.3;

/** LYLA as a VRM character: blinking, breathing, gesturing and talking with her voice. */
export default function VrmAvatar({
  state,
  framing,
  width,
  height,
  onError,
}: {
  state: AssistantState;
  framing: AvatarFraming;
  width: number;
  height: number;
  onError: (message: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  // Read every frame, so moving the Settings sliders reframes her without reloading the model.
  const framingRef = useRef(framing);
  framingRef.current = framing;
  // Likewise the size, so resizing her doesn't reload the model either.
  const sizeRef = useRef({ width, height });
  sizeRef.current = { width, height };
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const host = hostRef.current;
    const api = window.lyla;
    if (!host || !api) return;
    let disposed = false;
    const fail = (message: string) => {
      if (!disposed) onErrorRef.current(message);
    };

    // A fresh canvas per mount: a canvas whose context was lost can't be drawn on again.
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    const onLost = (e: Event) => {
      e.preventDefault();
      fail('the graphics context was lost');
    };
    canvas.addEventListener('webglcontextlost', onLost);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
    } catch (error) {
      canvas.remove();
      fail(error instanceof Error ? error.message : String(error));
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    let drawn = sizeRef.current;
    renderer.setSize(drawn.width, drawn.height);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(20, drawn.width / drawn.height, 0.1, 20);
    const light = new THREE.DirectionalLight(0xffffff, Math.PI);
    light.position.set(1, 1, 1).normalize();
    scene.add(light, new THREE.AmbientLight(0xffffff, 0.8));
    // What her eyes follow: the viewer, or off to the side while she thinks.
    const gaze = new THREE.Object3D();
    scene.add(gaze);

    let cue: AvatarCue | null = null;
    let cueStart = 0;
    let gesture: { name: Gesture; start: number } | null = null;
    // One at a time: a new sentence doesn't cut off a wave halfway.
    const startGesture = (name: Gesture) => {
      if (!gesture) gesture = { name, start: performance.now() };
    };
    const unCue = api.onAvatarCue((c) => {
      cue = c;
      cueStart = performance.now() - c.atMs;
      if (c.gesture) startGesture(c.gesture);
    });

    let vrm: VRM | null = null;
    const bone = (name: VRMHumanBoneName) => vrm?.humanoid.getNormalizedBoneNode(name) ?? null;

    void (async () => {
      try {
        const bytes = await api.loadAvatarModel();
        if (!bytes) throw new Error('no model file');
        const loader = new GLTFLoader();
        loader.register((parser) => new VRMLoaderPlugin(parser));
        const gltf = await loader.parseAsync(
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
          '',
        );
        const loaded = gltf.userData.vrm as VRM | undefined;
        if (!loaded) throw new Error('the file has no VRM data');
        if (disposed) {
          VRMUtils.deepDispose(gltf.scene);
          return;
        }
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.combineSkeletons(gltf.scene);
        VRMUtils.rotateVRM0(loaded);
        scene.add(loaded.scene);
        vrm = loaded;
        lowerArms();
        frameCamera();
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    })();

    // Which way each arm lies, and which way she faces, differ between VRM versions; lowerArms finds out.
    const side = { left: -1, right: 1 };
    let facing = 1;

    /** Out of the T-pose. Which way is "down" differs between VRM versions, so check and flip. */
    function lowerArms(): void {
      for (const which of ['left', 'right'] as const) {
        const u = bone(`${which}UpperArm`);
        const l = bone(`${which}LowerArm`);
        if (!u || !l) continue;
        u.rotation.z = side[which] * ARM_DOWN_RAD;
        vrm!.update(0);
        if (l.getWorldPosition(new THREE.Vector3()).y > u.getWorldPosition(new THREE.Vector3()).y) {
          side[which] = -side[which];
          u.rotation.z = side[which] * ARM_DOWN_RAD;
        }
      }
      // Her right arm lies along −X exactly when she faces +Z.
      facing = side.right;
    }

    // Where her head is at rest; the camera frames from here, not from the swaying head.
    const headRest = new THREE.Vector3(0, 1.4, 0);

    /** Head and shoulders, from wherever this model's head is. */
    function frameCamera(): void {
      vrm!.update(0);
      bone('head')?.getWorldPosition(headRest);
      placeCamera();
      if (vrm!.lookAt) vrm!.lookAt.target = gaze;
    }

    /** Moving the camera down (or left) makes her sit higher (or further right) in the frame. */
    function placeCamera(): void {
      const { offsetX, offsetY, zoom } = framingRef.current;
      const x = headRest.x - offsetX / 100;
      const y = headRest.y - offsetY / 100;
      camera.position.set(x, y, headRest.z + (1.8 * 100) / zoom);
      camera.lookAt(x, y - 0.12, headRest.z);
    }

    const moodWeight: Record<Mood, number> = { happy: 0, sad: 0, angry: 0, surprised: 0, relaxed: 0 };
    let body = basePose('idle', 0, 0);
    let pondering: number | null = null;
    let lastState = stateRef.current;
    let mouth = 0;
    let headYaw = 0;
    let headRoll = 0;
    let last = 0;
    let prev = performance.now();
    let blinkAt = prev + 2000 + Math.random() * 4000;
    let raf = 0;

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const s = stateRef.current;
      if (s !== lastState && s === 'celebrating') startGesture('cheer');
      lastState = s;
      // A small allowance so 30 fps on a 60 Hz screen doesn't drop to 20. Gestures always get 30.
      if (!vrm || now - last < (gesture ? 1000 / 30 : frameIntervalMs(s)) - 4) return;
      last = now;
      const dt = Math.min((now - prev) / 1000, 0.25);
      prev = now;
      const t = now / 1000;
      const ease = (k: number) => Math.min(1, dt * k);
      const faces = vrm.expressionManager;

      let blink = 0;
      if (now >= blinkAt) {
        const p = (now - blinkAt) / BLINK_MS;
        if (p < 1) blink = Math.sin(p * Math.PI);
        else blinkAt = now + 2000 + Math.random() * 4000;
      }
      faces?.setValue('blink', blink);

      const elapsed = now - cueStart;
      const level = s === 'speaking' && cue ? levelAt(cue.levels, cue.frameMs, elapsed) : 0;
      mouth += (level - mouth) * ease(20);
      faces?.setValue('aa', mouth);

      const cueMood = cue && elapsed < cue.levels.length * cue.frameMs ? cue.mood : null;
      const mood = (s === 'speaking' ? cueMood : null) ?? stateMood(s);
      for (const m of MOODS) {
        moodWeight[m] += ((m === mood ? 1 : 0) - moodWeight[m]) * ease(1 / MOOD_EASE_S);
        faces?.setValue(m, moodWeight[m]);
      }

      const thinking = s === 'thinking' || s === 'working';
      headYaw += (Math.sin(t * 0.5) * 0.05 + (thinking ? 0.15 : 0) - headYaw) * ease(4);
      headRoll += (Math.sin(t * 0.37) * 0.03 + (s === 'listening' ? 0.08 : 0) - headRoll) * ease(4);
      // The resting pose eases between idle, talking and thinking; a gesture blends in over it.
      pondering = thinkingSince(pondering, s, now);
      body = mixPose(body, basePose(bodyMode(s, pondering, now), mouth, t), ease(6));
      let pose = body;
      if (gesture) {
        const p = (now - gesture.start) / GESTURE_MS[gesture.name];
        if (p >= 1) gesture = null;
        else pose = withGesture(body, gesture.name, p);
      }
      applyArms(bone, pose, side, facing);
      const head = bone('head');
      if (head) {
        head.rotation.x = facing * pose.nod;
        head.rotation.y = headYaw + pose.shake;
        head.rotation.z = headRoll + pose.tilt;
      }
      const breath = Math.sin((t * 2 * Math.PI) / 4);
      const spine = bone('spine');
      const chest = bone('chest');
      if (spine) spine.rotation.x = breath * 0.015;
      if (chest) chest.rotation.x = breath * 0.01;
      if (sizeRef.current.width !== drawn.width || sizeRef.current.height !== drawn.height) {
        drawn = sizeRef.current;
        renderer.setSize(drawn.width, drawn.height);
        camera.aspect = drawn.width / drawn.height;
        camera.updateProjectionMatrix();
      }
      placeCamera();
      gaze.position.set(camera.position.x + (thinking ? 0.5 : 0), camera.position.y + (thinking ? 0.3 : 0), camera.position.z);

      vrm.update(dt);
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      unCue();
      canvas.removeEventListener('webglcontextlost', onLost);
      if (vrm) VRMUtils.deepDispose(vrm.scene);
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    };
  }, []);

  return <div ref={hostRef} className="vrm-avatar" style={{ width, height }} aria-label={`LYLA is ${state}`} />;
}

// Runs in a hidden Electron window: draws every picture of her head and writes the watch's image pack.
import fs from 'node:fs';
import { ipcRenderer } from 'electron';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import { isVrmFile } from '../../shared/avatar';
import { bodyList, changedArea, writePack, type Body, type HeadPose, type Picture } from '../../shared/watchHead';

interface Job {
  model: string;
  zoom: number;
  up: number;
  pack: string;
  preview: string;
}
interface Face {
  mood: number;
  lid: number;
  mouth: number;
}

const SIZE = { w: 410, h: 502 };
const MOODS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'relaxed'];
const NEUTRAL: Face = { mood: 0, lid: 0, mouth: 0 };
/** How open the mouth is for each shape: shut, small, medium, wide. */
const MOUTH = [0, 0.3, 0.6, 1];
const ARM_DOWN_RAD = 1.2;
/** The clock and her words lie over these rows, so they fade towards black. */
const FADE_TOP = 110;
const FADE_BOTTOM = 130;

const NOT_A_VRM = "That file isn't a VRM model";

async function loadVrm(file: string): Promise<VRM> {
  const bytes = fs.readFileSync(file);
  if (!isVrmFile(bytes)) throw new Error(NOT_A_VRM);
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader
    .parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '')
    .catch((error: unknown) => {
      throw new Error(`${NOT_A_VRM} (${error instanceof Error ? error.message : String(error)})`);
    });
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error(NOT_A_VRM);
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  return vrm;
}

/** Draws her in any pose and with any face, always the same way for the same input. */
function studio(vrm: VRM, job: Job): (pose: HeadPose, face: Face) => Uint16Array {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(SIZE.w, SIZE.h, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  // Softer than the desktop: skin and white clothes wash out on the watch's screen.
  const light = new THREE.DirectionalLight(0xffffff, Math.PI * 0.72);
  light.position.set(1, 1, 1).normalize();
  const gaze = new THREE.Object3D();
  scene.add(light, new THREE.AmbientLight(0xffffff, 0.6), gaze, vrm.scene);

  const bone = (name: VRMHumanBoneName) => vrm.humanoid.getNormalizedBoneNode(name);
  const height = (name: VRMHumanBoneName) => bone(name)!.getWorldPosition(new THREE.Vector3()).y;
  // Out of the T-pose. Which way is down differs between VRM versions, so check and flip.
  for (const [side, sign] of [['left', -1], ['right', 1]] as const) {
    const upper = bone(`${side}UpperArm`);
    if (!upper || !bone(`${side}LowerArm`)) continue;
    upper.rotation.z = sign * ARM_DOWN_RAD;
    vrm.update(0);
    if (height(`${side}LowerArm`) > height(`${side}UpperArm`)) upper.rotation.z = -sign * ARM_DOWN_RAD;
  }
  vrm.update(0);
  const head = bone('head')!;
  const rest = head.getWorldPosition(new THREE.Vector3());

  const camera = new THREE.PerspectiveCamera(20, SIZE.w / SIZE.h, 0.1, 20);
  const y = rest.y - job.up / 100;
  camera.position.set(rest.x, y, rest.z + (1.35 * 100) / job.zoom);
  camera.lookAt(rest.x, y, rest.z);
  if (vrm.lookAt) vrm.lookAt.target = gaze;

  const gl = renderer.getContext();
  const rgba = new Uint8Array(SIZE.w * SIZE.h * 4);
  const fade = Array.from({ length: SIZE.h }, (_, row) =>
    Math.min(1, 0.35 + (0.65 * row) / FADE_TOP, 0.15 + (0.85 * (SIZE.h - 1 - row)) / FADE_BOTTOM),
  );
  return (pose, face) => {
    head.rotation.set(0, pose.yaw, pose.roll);
    bone('spine')?.rotation.set(pose.breath * 0.015, 0, 0);
    bone('chest')?.rotation.set(pose.breath * 0.01, 0, 0);
    gaze.position.set(camera.position.x + pose.gazeX, camera.position.y + pose.gazeY, camera.position.z);
    const faces = vrm.expressionManager!;
    MOODS.forEach((mood, i) => i && faces.setValue(mood, i === face.mood ? 1 : 0));
    faces.setValue('blink', face.lid / 2);
    faces.setValue('aa', MOUTH[face.mouth]!);
    // Hair at rest, or it would still be swinging from the last picture and nothing would line up.
    vrm.springBoneManager?.reset();
    vrm.update(0);
    renderer.render(scene, camera);
    gl.readPixels(0, 0, SIZE.w, SIZE.h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    const pixels = new Uint16Array(SIZE.w * SIZE.h);
    for (let row = 0; row < SIZE.h; row++) {
      const dim = fade[row]!;
      for (let x = 0; x < SIZE.w; x++) {
        const at = ((SIZE.h - 1 - row) * SIZE.w + x) * 4;
        const [r, g, b] = [rgba[at]! * dim, rgba[at + 1]! * dim, rgba[at + 2]! * dim];
        pixels[row * SIZE.w + x] = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
      }
    }
    return pixels;
  };
}

/** Where eye pictures end and mouth pictures begin: the fewest pixels of either fall on the wrong side. */
function splitRow(neutral: Uint16Array, blink: Uint16Array, talk: Uint16Array): number {
  const changes = (now: Uint16Array) =>
    Array.from({ length: SIZE.h }, (_, row) => {
      let n = 0;
      for (let i = row * SIZE.w; i < (row + 1) * SIZE.w; i++) if (now[i] !== neutral[i]) n++;
      return n;
    });
  const [eyes, mouth] = [changes(blink), changes(talk)];
  let wrong = eyes.reduce((sum, n) => sum + n, 0);
  let [best, fewest] = [0, wrong];
  for (let row = 1; row < SIZE.h; row++) {
    wrong += mouth[row - 1]! - eyes[row - 1]!;
    if (wrong < fewest) [best, fewest] = [row, wrong];
  }
  return best;
}

function layered(base: Picture, ...patches: Picture[]): Uint16Array {
  const out = base.pixels.slice();
  for (const p of patches) {
    for (let y = 0; y < p.h; y++) out.set(p.pixels.subarray(y * p.w, (y + 1) * p.w), (p.y + y) * SIZE.w + p.x);
  }
  return out;
}

function savePreview(tiles: [string, Uint16Array][], file: string): void {
  const [w, h, gap] = [SIZE.w / 2, SIZE.h / 2, 16];
  const sheet = document.createElement('canvas');
  sheet.width = 4 * (w + gap) + gap;
  sheet.height = Math.ceil(tiles.length / 4) * (h + 40) + gap;
  const to = sheet.getContext('2d')!;
  to.fillStyle = '#3a4048';
  to.fillRect(0, 0, sheet.width, sheet.height);
  tiles.forEach(([name, pixels], n) => {
    const one = document.createElement('canvas');
    [one.width, one.height] = [SIZE.w, SIZE.h];
    const image = new ImageData(SIZE.w, SIZE.h);
    pixels.forEach((v, i) => image.data.set([(v >> 11) * 8.2, ((v >> 5) & 63) * 4.05, (v & 31) * 8.2, 255], i * 4));
    one.getContext('2d')!.putImageData(image, 0, 0);
    const [x, y] = [gap + (n % 4) * (w + gap), gap + Math.floor(n / 4) * (h + 40)];
    to.save();
    to.beginPath();
    to.roundRect(x, y, w, h, 30);
    to.clip();
    to.drawImage(one, x, y, w, h);
    to.restore();
    to.fillStyle = '#fff';
    to.font = '16px Segoe UI';
    to.textAlign = 'center';
    to.fillText(name, x + w / 2, y + h + 20);
  });
  fs.writeFileSync(file, Buffer.from(sheet.toDataURL('image/png').split(',')[1]!, 'base64'));
}

async function run(job: Job): Promise<string> {
  const say = (text: string) => ipcRenderer.send('say', text);
  const vrm = await loadVrm(job.model);
  if (!vrm.expressionManager) throw new Error('This model has no expressions');
  const draw = studio(vrm, job);
  const list = bodyList();
  // Models can have an expression that is there but empty, so look at what each one does.
  const plain = draw(list[0]!.pose, NEUTRAL);
  const works = (face: Partial<Face>) => draw(list[0]!.pose, { ...NEUTRAL, ...face }).some((v, i) => v !== plain[i]);
  if (!works({ lid: 2 })) throw new Error('This model has no working "blink" expression');
  if (!works({ mouth: 3 })) throw new Error('This model has no working "aa" expression');
  MOODS.forEach((name, mood) => {
    if (mood && !works({ mood })) say(`Warning: this model has no working "${name}" expression; she will look neutral instead`);
  });
  const tiles: [string, Uint16Array][] = [];
  let worst = 0;
  const bodies: Body[] = list.map(({ pose, moods }, index) => {
    const base = draw(pose, NEUTRAL);
    const faces = moods ? MOODS.map((_, mood) => mood) : [0];
    const split = splitRow(
      base,
      draw(pose, { ...NEUTRAL, lid: 2 }),
      draw(pose, { ...NEUTRAL, mouth: 3 }),
    );
    const eyes = faces.flatMap((mood) => [0, 1, 2].map((lid) => changedArea(base, draw(pose, { mood, lid, mouth: 0 }), SIZE, 0, split)));
    const mouths = faces.flatMap((mood) => [0, 1, 2, 3].map((mouth) => changedArea(base, draw(pose, { mood, lid: 0, mouth }), SIZE, split, SIZE.h)));
    const body: Body = { base: { x: 0, y: 0, ...SIZE, pixels: base }, eyes, mouths };

    // The layers must add up to what drawing her directly gives.
    if (index % 10 === 0) {
      for (const mood of faces) {
        for (const [lid, mouth] of [[0, 0], [1, 2], [2, 3]] as const) {
          const want = draw(pose, { mood, lid, mouth });
          const got = layered(body.base, eyes[mood * 3 + lid]!, mouths[mood * 4 + mouth]!);
          const wrong = want.reduce((n, v, i) => n + (v === got[i] ? 0 : 1), 0) / want.length;
          worst = Math.max(worst, wrong);
          if (wrong > 0.005) throw new Error(`The layers don't line up for picture ${index}, ${MOODS[mood]}: ${(wrong * 100).toFixed(1)}% is wrong`);
        }
      }
    }
    if (index === 0) {
      for (const mood of faces.slice(1)) tiles.push([MOODS[mood]!, layered(body.base, eyes[mood * 3]!, mouths[mood * 4]!)]);
      tiles.unshift(['speaking', layered(body.base, eyes[0]!, mouths[2]!)]);
    }
    if (index === 0 || index === 60 || index === 120) tiles.splice(index / 60, 0, [['idle', 'listening', 'thinking'][index / 60]!, base]);
    if (index % 44 === 43) say(`Drew ${index + 1} of ${list.length}`);
    return body;
  });
  say(`Layers line up: at most ${(worst * 100).toFixed(2)}% of a picture differs`);
  const pack = writePack(SIZE, bodies);
  savePreview(tiles, job.preview);
  // Under its final name only once it is whole.
  fs.writeFileSync(`${job.pack}.part`, pack);
  fs.renameSync(`${job.pack}.part`, job.pack);
  return `${job.pack}: ${(pack.length / 1e6).toFixed(1)} MB`;
}

ipcRenderer.once('job', (_event, job: Job) => {
  run(job).then(
    (text) => ipcRenderer.send('end', true, text),
    (error: unknown) => ipcRenderer.send('end', false, error instanceof Error ? error.message : String(error)),
  );
});
ipcRenderer.send('ready');

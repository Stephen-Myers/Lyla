import fs from 'node:fs';
import path from 'node:path';
import { AVATAR_MAX_BYTES, isVrmFile } from '../../shared/avatar';

// No Electron import here, so the file handling can be unit tested.

export function avatarModelPath(userData: string): string {
  return path.join(userData, 'avatar', 'avatar.vrm');
}

/** Checks a picked file and copies it over the current model; a refused or failed copy leaves the old one. */
export function installAvatarFile(
  src: string,
  dest: string,
  maxBytes = AVATAR_MAX_BYTES,
): { ok: true } | { ok: false; message: string } {
  if (fs.statSync(src).size > maxBytes) return { ok: false, message: 'That model is over 200 MB.' };
  const head = Buffer.alloc(4);
  const fd = fs.openSync(src, 'r');
  try {
    fs.readSync(fd, head, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!isVrmFile(head)) {
    return { ok: false, message: "That file isn't a VRM model. In VRoid Studio use Export → Export as VRM." };
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp`;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dest);
  return { ok: true };
}

export function readAvatarModel(dest: string): Uint8Array | null {
  try {
    return fs.readFileSync(dest);
  } catch {
    return null;
  }
}

export function avatarStamp(dest: string): number | null {
  try {
    return fs.statSync(dest).mtimeMs;
  } catch {
    return null;
  }
}

import fs from 'node:fs/promises';
import { nativeImage } from 'electron';
import type { PreparedImage } from '../context';
import type { CaptureResult } from '../types';
import { takeCapturedImage } from '../capture/electron';

const MAX_EDGE = 1600;

/** Shrink a capture before it is sent to a vision model, straight from memory when possible. */
export async function preprocessWithElectron(capture: CaptureResult): Promise<PreparedImage> {
  const original =
    takeCapturedImage(capture) ?? (capture.filePath ? nativeImage.createFromPath(capture.filePath) : null);
  if (!original) {
    throw new Error('The screenshot is no longer available.');
  }
  if (original.isEmpty()) {
    if (!capture.filePath) throw new Error('The screenshot came back empty.');
    const bytes = await fs.readFile(capture.filePath);
    return { bytes, mimeType: 'image/png', width: capture.width, height: capture.height };
  }
  const size = original.getSize();
  const longest = Math.max(size.width, size.height);
  const scale = longest > MAX_EDGE ? MAX_EDGE / longest : 1;
  const image =
    scale < 1
      ? original.resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
          quality: 'good',
        })
      : original;
  const bytes = image.toJPEG(75);
  const out = image.getSize();
  return { bytes, mimeType: 'image/jpeg', width: out.width, height: out.height };
}

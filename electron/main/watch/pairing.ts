import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { nanoid } from 'nanoid';
import { z } from 'zod';

/** The secret this PC shares with one watch. It encrypts the link and proves each side to the other. */
export interface Pairing {
  id: string;
  key: Buffer;
}

const saved = z.object({ id: z.string().min(1).max(40), key: z.string().regex(/^[0-9a-f]{64}$/) });

export function newPairing(): Pairing {
  const letters = nanoid(40).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).padEnd(8, '0');
  return { id: `lyla-watch-${letters}`, key: randomBytes(32) };
}

/** Keeps the secret apart from the settings, which every window can read. */
export class PairingStore {
  private known: Pairing | null | undefined;

  constructor(
    private file: string,
    private box: { encrypt(text: string): Buffer; decrypt(bytes: Buffer): string },
  ) {}

  load(): Pairing | null {
    if (this.known !== undefined) return this.known;
    try {
      const { id, key } = saved.parse(JSON.parse(this.box.decrypt(fs.readFileSync(this.file))));
      this.known = { id, key: Buffer.from(key, 'hex') };
    } catch {
      this.known = null;
    }
    return this.known;
  }

  /** Replaces any earlier pairing: the watch that had it can no longer connect. */
  save(pairing: Pairing): void {
    fs.writeFileSync(this.file, this.box.encrypt(JSON.stringify({ id: pairing.id, key: pairing.key.toString('hex') })));
    this.known = pairing;
  }

  forget(): void {
    fs.rmSync(this.file, { force: true });
    this.known = null;
  }
}

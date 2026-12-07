import fs from 'node:fs';
import path from 'node:path';
import type { StorageUsage } from '../shared/types';
import { logger } from './logging';

/** A kind of file LYLA leaves on disk, and how long to keep it. */
export interface RetentionRule {
  id: string;
  /** Shown in Settings → Storage. */
  label: string;
  dir: string;
  match: RegExp;
  /** Files older than this are removed. */
  maxAgeMs?: number;
  /** Only this many of the newest files are kept. */
  maxFiles?: number;
  /** Files never removed, such as the log being written now. */
  keep?: () => Array<string | null>;
  /** Whether Settings offers a Clear button. */
  clearable: boolean;
}

interface FileInfo {
  file: string;
  bytes: number;
  modifiedAt: number;
}

function listFiles(rule: RetentionRule): FileInfo[] {
  let names: string[];
  try {
    names = fs.readdirSync(rule.dir);
  } catch {
    return []; // The folder does not exist yet.
  }
  const files: FileInfo[] = [];
  for (const name of names) {
    if (!rule.match.test(name)) continue;
    const file = path.join(rule.dir, name);
    try {
      const stat = fs.statSync(file);
      if (stat.isFile()) files.push({ file, bytes: stat.size, modifiedAt: stat.mtimeMs });
    } catch {
      // Removed while we looked.
    }
  }
  return files.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

function remove(files: FileInfo[], rule: RetentionRule): { removed: number; freedBytes: number } {
  const keep = new Set((rule.keep?.() ?? []).filter(Boolean).map((f) => path.resolve(f!)));
  let removed = 0;
  let freedBytes = 0;
  for (const info of files) {
    if (keep.has(path.resolve(info.file))) continue;
    try {
      fs.unlinkSync(info.file);
      removed += 1;
      freedBytes += info.bytes;
    } catch {
      // In use or already gone; try again next sweep.
    }
  }
  return { removed, freedBytes };
}

/** Remove what a rule no longer keeps. */
export function sweepRule(rule: RetentionRule, now = Date.now()): { removed: number; freedBytes: number } {
  if (rule.maxAgeMs === undefined && rule.maxFiles === undefined) return { removed: 0, freedBytes: 0 };
  const doomed = listFiles(rule).filter(
    (info, index) =>
      (rule.maxFiles !== undefined && index >= rule.maxFiles) ||
      (rule.maxAgeMs !== undefined && now - info.modifiedAt > rule.maxAgeMs),
  );
  return remove(doomed, rule);
}

export function measureRule(rule: RetentionRule): StorageUsage {
  const files = listFiles(rule);
  return {
    id: rule.id,
    label: rule.label,
    files: files.length,
    bytes: files.reduce((sum, f) => sum + f.bytes, 0),
    clearable: rule.clearable,
  };
}

/** Cleans up files LYLA leaves behind: at startup, then every few hours. */
export class Janitor {
  private timer: ReturnType<typeof setInterval> | null = null;

  /** Rules are read on every sweep so Settings changes apply. */
  constructor(private rules: () => RetentionRule[]) {}

  sweep(now = Date.now()): { removed: number; freedBytes: number } {
    let removed = 0;
    let freedBytes = 0;
    for (const rule of this.rules()) {
      const result = sweepRule(rule, now);
      removed += result.removed;
      freedBytes += result.freedBytes;
    }
    if (removed) logger.info('janitor', 'Removed old files', { removed, freedBytes });
    return { removed, freedBytes };
  }

  start(intervalMs = 6 * 60 * 60 * 1000): void {
    this.stop();
    this.sweep();
    this.timer = setInterval(() => this.sweep(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  usage(): StorageUsage[] {
    return this.rules().map(measureRule);
  }

  /** Delete everything a clearable rule covers, except files it must keep. */
  clear(id: string): StorageUsage[] {
    const rule = this.rules().find((r) => r.id === id);
    if (rule?.clearable) {
      const result = remove(listFiles(rule), rule);
      logger.info('janitor', `Cleared ${rule.label}`, result);
    }
    return this.usage();
  }
}

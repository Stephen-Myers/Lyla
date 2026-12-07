import { nanoid } from 'nanoid';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logging';

export type MemoryKind = 'short' | 'session' | 'long' | 'task';

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  key?: string;
  content: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  importance: number;
}

interface MemoryFile {
  entries: MemoryEntry[];
}

/** Where memory lives in the app's user-data folder. */
export function memoryPathIn(userDataDir: string): string {
  return path.join(userDataDir, 'memory', 'lyla-memory.json');
}

/**
 * Used when no path is given (tests, scripts). Builds before this fix also
 * wrote here by mistake, because the Electron lookup they tried fails in an
 * ES module.
 */
export function fallbackMemoryPath(): string {
  return path.join(process.cwd(), 'data', 'memory', 'lyla-memory.json');
}

/**
 * Copy memories from an old location when the new file does not exist yet.
 * Returns true when it copied something.
 */
export function adoptMemoryFile(from: string, to: string): boolean {
  try {
    if (fs.existsSync(to) || !fs.existsSync(from)) return false;
    const parsed = JSON.parse(fs.readFileSync(from, 'utf8')) as Partial<MemoryFile>;
    if (!Array.isArray(parsed.entries) || !parsed.entries.length) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    logger.info('memory', 'Moved memories to the user-data folder', { count: parsed.entries.length });
    return true;
  } catch (error) {
    logger.warn('memory', 'Could not move memories from the old location', error);
    return false;
  }
}

/** Words too common to pick out a memory on their own. */
const FILLER_WORDS = new Set([
  'a', 'an', 'the', 'i', 'me', 'my', 'mine', 'you', 'your', 'we', 'our', 'it', 'its', 'this', 'that',
  'these', 'those', 'to', 'of', 'and', 'or', 'in', 'on', 'at', 'for', 'with', 'about', 'from', 'is',
  'are', 'was', 'be', 'am', 'do', 'did', 'what', 'all', 'everything', 'anything', 'something',
  'memory', 'memories', 'stuff', 'thing', 'things', 'related', 'info', 'information',
]);

function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).map((w) => w.replace(/'s$/, '').replace(/'/g, ''));
}

/**
 * Persistent memory. Only stores useful/stable facts, explicit remembers,
 * preferences, and ongoing project/task context — not every utterance.
 */
export class MemoryStore {
  private filePath: string;
  private data: MemoryFile = { entries: [] };
  private sessionId = nanoid(8);

  constructor(filePath?: string) {
    this.filePath = filePath ?? fallbackMemoryPath();
    this.load();
  }

  private load(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      if (fs.existsSync(this.filePath)) {
        this.data = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as MemoryFile;
      } else {
        this.save();
      }
    } catch (error) {
      logger.error('memory', 'Failed to load memory store', error);
      this.data = { entries: [] };
      // Keep the unreadable file instead of overwriting it on the next save.
      try {
        if (fs.existsSync(this.filePath)) fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}.bak`);
      } catch {
        // Nothing more to do; the next save still writes a fresh file.
      }
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      // Write a temporary file, then rename it over the old one, so a crash
      // mid-write never leaves half a memory file.
      const temp = `${this.filePath}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(temp, this.filePath);
    } catch (error) {
      logger.error('memory', 'Failed to save memory store', error);
    }
  }

  remember(content: string, options: Partial<Omit<MemoryEntry, 'id' | 'content' | 'createdAt' | 'updatedAt'>> = {}): MemoryEntry {
    const now = Date.now();
    const entry: MemoryEntry = {
      id: nanoid(),
      kind: options.kind ?? 'long',
      key: options.key,
      content: content.trim(),
      tags: options.tags ?? [],
      createdAt: now,
      updatedAt: now,
      importance: options.importance ?? 50,
    };
    this.data.entries.push(entry);
    this.save();
    logger.info('memory', 'Stored memory', { id: entry.id, kind: entry.kind });
    return entry;
  }

  /**
   * Memories a forget request points at. Every meaningful word of the query
   * must appear as a whole word, so "forget a" matches nothing instead of
   * every memory that contains the letter a.
   */
  findForForget(query: string): MemoryEntry[] {
    const terms = wordsOf(query).filter((w) => !FILLER_WORDS.has(w));
    if (!terms.length) return [];
    return this.data.entries.filter((entry) => {
      const words = new Set(wordsOf(`${entry.key ?? ''} ${entry.content} ${entry.tags.join(' ')}`));
      return terms.every((term) => words.has(term));
    });
  }

  /** Remove exactly these memories. */
  forgetIds(ids: Iterable<string>): MemoryEntry[] {
    const doomed = new Set(ids);
    const removed = this.data.entries.filter((e) => doomed.has(e.id));
    if (!removed.length) return [];
    this.data.entries = this.data.entries.filter((e) => !doomed.has(e.id));
    this.save();
    return removed;
  }

  forget(query: string): MemoryEntry[] {
    return this.forgetIds(this.findForForget(query).map((e) => e.id));
  }

  forgetAll(kind?: MemoryKind): number {
    const before = this.data.entries.length;
    this.data.entries = kind ? this.data.entries.filter((e) => e.kind !== kind) : [];
    this.save();
    return before - this.data.entries.length;
  }

  search(query: string, limit = 8): MemoryEntry[] {
    const q = query.toLowerCase().trim();
    if (!q) {
      return [...this.data.entries]
        .sort((a, b) => b.importance - a.importance || b.updatedAt - a.updatedAt)
        .slice(0, limit);
    }
    return this.data.entries
      .map((entry) => {
        const hay = `${entry.key ?? ''} ${entry.content} ${entry.tags.join(' ')}`.toLowerCase();
        let score = 0;
        for (const token of q.split(/\s+/)) {
          if (hay.includes(token)) score += 1;
        }
        if (entry.kind === 'long') score += 0.5;
        score += entry.importance / 200;
        return { entry, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.entry);
  }

  list(kind?: MemoryKind): MemoryEntry[] {
    return this.data.entries
      .filter((e) => (kind ? e.kind === kind : true))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  toPromptBlock(query?: string): string {
    const entries = query ? this.search(query, 6) : this.list('long').slice(0, 6);
    if (!entries.length) return 'No long-term memories relevant right now.';
    return entries.map((e) => `- (${e.kind}) ${e.content}`).join('\n');
  }

  getSessionId(): string {
    return this.sessionId;
  }
}

import type { UsageDelta, UsagePurpose, UsageRow } from './usage';
import { nanoid } from 'nanoid';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  CoreSection,
  FactKind,
  FactStatus,
  MemoryEpisode,
  MemoryFact,
  MemorySavePolicy,
} from '../shared/types';
import { cosine, fromBlob, toBlob, type Embedder } from './embeddings';
import { logger } from './logging';
import { estimateTokens, fingerprint, ftsQuery, wordOverlap, wordsOf, FILLER_WORDS } from './memoryText';

/**
 * LYLA's long-term memory: one SQLite file in the user-data folder.
 *
 *   core      notes that are always in the prompt (about you, your goals)
 *   messages  every conversation, saved as it happens
 *   sessions  a conversation; a new one starts after 30 minutes of quiet
 *   episodes  a summary of each finished session
 *   facts     single facts, from "remember…" or learned from episodes
 *   forgotten fingerprints of forgotten facts, so they are not learned again
 *
 * Facts fade unless they are recalled (see `strength`), and weak ones are
 * archived, not deleted. Pinned facts and things you asked her to remember
 * never fade.
 */

export const SESSION_GAP_MS = 30 * 60_000;
/** A fact unrecalled for this long has about a third of its strength left. */
const DECAY_DAYS = 90;
/** Below this strength a fact is archived. */
const ARCHIVE_BELOW = 8;
/** At most this many active facts; past it, the weakest are archived. */
export const MAX_ACTIVE_FACTS = 5000;
const DAY_MS = 24 * 60 * 60_000;

export const CORE_SECTIONS: CoreSection[] = ['about_you', 'relationship', 'goals'];

/** Where memory lives in the app's user-data folder. */
export function memoryPathIn(userDataDir: string): string {
  return path.join(userDataDir, 'memory', 'lyla.db');
}

/** The JSON files earlier versions kept memories in. */
export function legacyMemoryFiles(userDataDir: string): string[] {
  return [
    path.join(userDataDir, 'memory', 'lyla-memory.json'),
    path.join(process.cwd(), 'data', 'memory', 'lyla-memory.json'),
  ];
}

/** Used when no path is given (tests and scripts). */
export function fallbackMemoryPath(): string {
  return path.join(process.cwd(), 'data', 'memory', 'lyla.db');
}

const SCHEMA = [
  // Version 1
  `
  CREATE TABLE facts (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'fact',
    status TEXT NOT NULL DEFAULT 'active',
    pinned INTEGER NOT NULL DEFAULT 0,
    sensitive INTEGER NOT NULL DEFAULT 0,
    importance INTEGER NOT NULL DEFAULT 50,
    source TEXT NOT NULL DEFAULT 'learned',
    core_section TEXT,
    episode_id TEXT,
    superseded_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_recalled_at INTEGER,
    recall_count INTEGER NOT NULL DEFAULT 0,
    embedding BLOB,
    embedding_model TEXT
  );
  CREATE INDEX facts_status ON facts(status);
  CREATE VIRTUAL TABLE facts_fts USING fts5(content, content='facts', content_rowid='rowid', tokenize='porter unicode61');
  CREATE TRIGGER facts_ai AFTER INSERT ON facts BEGIN
    INSERT INTO facts_fts(rowid, content) VALUES (new.rowid, new.content);
  END;
  CREATE TRIGGER facts_ad AFTER DELETE ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
  END;
  CREATE TRIGGER facts_au AFTER UPDATE OF content ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
    INSERT INTO facts_fts(rowid, content) VALUES (new.rowid, new.content);
  END;

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL,
    rolling_summary TEXT NOT NULL DEFAULT '',
    summarized_until INTEGER NOT NULL DEFAULT 0,
    processed_at INTEGER
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_session ON messages(session_id, created_at);

  CREATE TABLE episodes (
    id TEXT PRIMARY KEY,
    session_id TEXT UNIQUE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    summary TEXT NOT NULL,
    topics TEXT NOT NULL DEFAULT '[]',
    mood TEXT NOT NULL DEFAULT '',
    open_threads TEXT NOT NULL DEFAULT '[]'
  );
  CREATE VIRTUAL TABLE episodes_fts USING fts5(summary, topics, content='episodes', content_rowid='rowid', tokenize='porter unicode61');
  CREATE TRIGGER episodes_ai AFTER INSERT ON episodes BEGIN
    INSERT INTO episodes_fts(rowid, summary, topics) VALUES (new.rowid, new.summary, new.topics);
  END;
  CREATE TRIGGER episodes_ad AFTER DELETE ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, summary, topics) VALUES ('delete', old.rowid, old.summary, old.topics);
  END;
  CREATE TRIGGER episodes_au AFTER UPDATE ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, summary, topics) VALUES ('delete', old.rowid, old.summary, old.topics);
    INSERT INTO episodes_fts(rowid, summary, topics) VALUES (new.rowid, new.summary, new.topics);
  END;

  CREATE TABLE core_memory (
    section TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE forgotten (
    fingerprint TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE usage_daily (
    day TEXT NOT NULL,
    purpose TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    audio_ms INTEGER NOT NULL DEFAULT 0,
    chars INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, purpose)
  );
  `,
];

interface FactRow {
  id: string;
  content: string;
  kind: string;
  status: string;
  pinned: number;
  sensitive: number;
  importance: number;
  source: string;
  core_section: string | null;
  episode_id: string | null;
  created_at: number;
  updated_at: number;
  last_recalled_at: number | null;
  recall_count: number;
  embedding?: Uint8Array | null;
  embedding_model?: string | null;
}

interface EpisodeRow {
  id: string;
  started_at: number;
  ended_at: number;
  summary: string;
  topics: string;
  mood: string;
  open_threads: string;
}

export interface SessionInfo {
  id: string;
  startedAt: number;
  lastActiveAt: number;
  rollingSummary: string;
  summarizedUntil: number;
  processedAt: number | null;
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface RememberOptions {
  kind?: FactKind;
  importance?: number;
  /** Accepted for older callers; stored facts no longer carry tags. */
  tags?: string[];
}

export interface LearnedFact {
  content: string;
  kind?: FactKind;
  importance?: number;
  sensitive?: boolean;
  episodeId?: string | null;
  coreSection?: CoreSection | null;
}

export interface RecallOptions {
  /** Most tokens of facts to return. */
  budgetTokens?: number;
  limit?: number;
  includeArchived?: boolean;
  /** Count this as a recall, which keeps the facts from fading. Default true. */
  markRecalled?: boolean;
}

function toFact(row: FactRow): MemoryFact {
  return {
    id: row.id,
    content: row.content,
    kind: row.kind as FactKind,
    status: row.status as FactStatus,
    pinned: Boolean(row.pinned),
    sensitive: Boolean(row.sensitive),
    importance: row.importance,
    source: row.source as MemoryFact['source'],
    coreSection: (row.core_section as CoreSection | null) ?? null,
    episodeId: row.episode_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRecalledAt: row.last_recalled_at,
    recallCount: row.recall_count,
  };
}

function toEpisode(row: EpisodeRow): MemoryEpisode {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    summary: row.summary,
    topics: parseList(row.topics),
    mood: row.mood,
    openThreads: parseList(row.open_threads),
  };
}

function parseList(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

const FACT_COLUMNS =
  'id, content, kind, status, pinned, sensitive, importance, source, core_section, episode_id, created_at, updated_at, last_recalled_at, recall_count';

/**
 * How strongly a fact is held, from 0 to its importance. It fades with time
 * since it was last confirmed or recalled; each recall makes it fade slower,
 * like spaced repetition. Pinned facts do not fade.
 */
export function strength(fact: MemoryFact, now = Date.now()): number {
  if (fact.pinned || fact.source === 'user') return fact.importance;
  const since = Math.max(fact.updatedAt, fact.lastRecalledAt ?? 0);
  const ageDays = Math.max(0, now - since) / DAY_MS;
  return fact.importance * Math.exp(-ageDays / (DECAY_DAYS * (1 + 0.5 * fact.recallCount)));
}

export class MemoryStore {
  private db: DatabaseSync;
  private embedder: Embedder | null = null;
  private readonly now: () => number;
  private currentSessionId: string | null = null;
  private inTransaction = false;

  constructor(
    dbPath: string = fallbackMemoryPath(),
    options: { legacyJson?: string[]; now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    try {
      this.db = openDatabase(dbPath);
    } catch (error) {
      // Keep the unreadable file for recovery and start a fresh one.
      logger.error('memory', 'Memory database unreadable; starting a new one', error);
      const backup = `${dbPath}.corrupt-${Date.now()}.bak`;
      fs.renameSync(dbPath, backup);
      for (const extra of ['-wal', '-shm']) fs.rmSync(`${dbPath}${extra}`, { force: true });
      this.db = openDatabase(dbPath);
    }
    openStores.add(this);
    for (const file of options.legacyJson ?? []) {
      if (this.importLegacyJson(file)) break;
    }
  }

  close(): void {
    openStores.delete(this);
    try {
      this.db.close();
    } catch {
      // Already closed.
    }
  }

  setEmbedder(embedder: Embedder | null): void {
    this.embedder = embedder;
  }

  getEmbedder(): Embedder | null {
    return this.embedder;
  }

  // ---------------------------------------------------------------- facts

  /** Save something the user asked her to remember. It never fades. */
  remember(content: string, options: RememberOptions = {}): MemoryFact {
    const fact = this.insertFact({
      content: content.trim(),
      kind: options.kind ?? 'fact',
      status: 'active',
      pinned: true,
      sensitive: false,
      importance: options.importance ?? 70,
      source: 'user',
      coreSection: null,
      episodeId: null,
    });
    // Saying it again on purpose overrides an earlier "forget".
    this.db.prepare('DELETE FROM forgotten WHERE fingerprint = ?').run(fingerprint(fact.content));
    logger.info('memory', 'Stored memory', { id: fact.id });
    void this.embedFacts([fact.id]);
    return fact;
  }

  /**
   * Save a fact learned from a conversation. Forgotten facts are not learned
   * again. The save policy decides whether it waits for approval.
   */
  learn(candidate: LearnedFact, policy: MemorySavePolicy): MemoryFact | null {
    const content = candidate.content.trim();
    if (!content || this.isForgotten(content)) return null;
    const sensitive = Boolean(candidate.sensitive);
    const needsApproval =
      policy === 'ask' || (policy === 'ask-sensitive' && sensitive) || Boolean(candidate.coreSection);
    const fact = this.insertFact({
      content,
      kind: candidate.kind ?? 'fact',
      status: needsApproval ? 'pending' : 'active',
      pinned: false,
      sensitive,
      importance: clamp(candidate.importance ?? 50, 0, 100),
      source: 'learned',
      coreSection: candidate.coreSection ?? null,
      episodeId: candidate.episodeId ?? null,
    });
    void this.embedFacts([fact.id]);
    return fact;
  }

  /** Replace an old fact with a newer version. The old one is kept as superseded. */
  supersede(oldId: string, candidate: LearnedFact, policy: MemorySavePolicy): MemoryFact | null {
    const old = this.getFact(oldId);
    const next = this.learn({ importance: old?.importance, ...candidate }, policy);
    if (old && next && next.status === 'active') {
      this.db
        .prepare("UPDATE facts SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?")
        .run(next.id, this.now(), oldId);
    }
    return next;
  }

  /** The same fact came up again: it is confirmed, so it fades from now. */
  reinforce(id: string, importance?: number): void {
    this.db
      .prepare('UPDATE facts SET updated_at = ?, importance = MAX(importance, ?) WHERE id = ?')
      .run(this.now(), importance ?? 0, id);
  }

  private insertFact(fact: Omit<MemoryFact, 'id' | 'createdAt' | 'updatedAt' | 'lastRecalledAt' | 'recallCount'>): MemoryFact {
    const now = this.now();
    const full: MemoryFact = { ...fact, id: nanoid(), createdAt: now, updatedAt: now, lastRecalledAt: null, recallCount: 0 };
    this.db
      .prepare(
        `INSERT INTO facts (id, content, kind, status, pinned, sensitive, importance, source, core_section, episode_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.content,
        full.kind,
        full.status,
        full.pinned ? 1 : 0,
        full.sensitive ? 1 : 0,
        Math.round(full.importance),
        full.source,
        full.coreSection,
        full.episodeId,
        now,
        now,
      );
    return full;
  }

  getFact(id: string): MemoryFact | null {
    const row = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts WHERE id = ?`).get(id) as FactRow | undefined;
    return row ? toFact(row) : null;
  }

  /** Active facts, newest first. */
  list(status: FactStatus = 'active', limit = 1000): MemoryFact[] {
    return (
      this.db
        .prepare(`SELECT ${FACT_COLUMNS} FROM facts WHERE status = ? ORDER BY updated_at DESC LIMIT ?`)
        .all(status, limit) as unknown as FactRow[]
    ).map(toFact);
  }

  pending(): MemoryFact[] {
    return this.list('pending', 200);
  }

  setPinned(id: string, pinned: boolean): void {
    this.db.prepare('UPDATE facts SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  }

  /** Approve a learned fact. A suggested core note is added to its section instead. */
  approve(id: string): void {
    const fact = this.getFact(id);
    if (!fact || fact.status !== 'pending') return;
    if (fact.coreSection) {
      const current = this.getCore()[fact.coreSection];
      this.setCore(fact.coreSection, current ? `${current}\n${fact.content}` : fact.content);
      this.db.prepare('DELETE FROM facts WHERE id = ?').run(id);
      return;
    }
    this.db.prepare("UPDATE facts SET status = 'active', updated_at = ? WHERE id = ?").run(this.now(), id);
  }

  /** Turn down a learned fact; it will not be learned again. */
  reject(id: string): void {
    this.forgetIds([id]);
  }

  /**
   * Facts a forget request points at. Every meaningful word of the query must
   * appear as a whole word, so "forget a" matches nothing.
   */
  findForForget(query: string): MemoryFact[] {
    const terms = wordsOf(query).filter((w) => !FILLER_WORDS.has(w));
    if (!terms.length) return [];
    return this.allFacts().filter((fact) => {
      const words = new Set(wordsOf(fact.content));
      return terms.every((term) => words.has(term));
    });
  }

  /**
   * Delete exactly these facts and leave fingerprints behind, so they are not
   * learned again from old conversations.
   */
  forgetIds(ids: Iterable<string>): MemoryFact[] {
    const removed: MemoryFact[] = [];
    this.transaction(() => {
      for (const id of new Set(ids)) {
        const fact = this.getFact(id);
        if (!fact) continue;
        this.db.prepare('DELETE FROM facts WHERE id = ?').run(id);
        this.db
          .prepare('INSERT OR IGNORE INTO forgotten (fingerprint, created_at) VALUES (?, ?)')
          .run(fingerprint(fact.content), this.now());
        removed.push(fact);
      }
    });
    if (removed.length) logger.info('memory', 'Forgot memories', { count: removed.length });
    return removed;
  }

  /**
   * Forget the facts that match, and scrub the words from saved
   * conversations and episode summaries too.
   */
  forget(query: string): MemoryFact[] {
    const removed = this.forgetIds(this.findForForget(query).map((f) => f.id));
    this.scrub(query);
    return removed;
  }

  /** Remove every message and episode sentence that contains all the query's key words. */
  scrub(query: string): number {
    const terms = wordsOf(query).filter((w) => !FILLER_WORDS.has(w));
    if (!terms.length) return 0;
    const hasAll = (text: string) => {
      const words = new Set(wordsOf(text));
      return terms.every((t) => words.has(t));
    };
    let changed = 0;
    this.transaction(() => {
      const like = `%${terms[0]}%`;
      const messages = this.db
        .prepare('SELECT id, content FROM messages WHERE content LIKE ?')
        .all(like) as Array<{ id: string; content: string }>;
      for (const m of messages) {
        if (!hasAll(m.content)) continue;
        this.db.prepare("UPDATE messages SET content = '[forgotten]' WHERE id = ?").run(m.id);
        changed += 1;
      }
      const episodes = this.db
        .prepare('SELECT id, summary FROM episodes WHERE summary LIKE ?')
        .all(like) as Array<{ id: string; summary: string }>;
      for (const e of episodes) {
        const sentences = e.summary.split(/(?<=[.!?])\s+/);
        const kept = sentences.filter((s) => !terms.some((t) => wordsOf(s).includes(t)));
        if (kept.length === sentences.length) continue;
        this.db.prepare('UPDATE episodes SET summary = ? WHERE id = ?').run(kept.join(' ') || '[forgotten]', e.id);
        changed += 1;
      }
    });
    return changed;
  }

  isForgotten(content: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM forgotten WHERE fingerprint = ?').get(fingerprint(content)));
  }

  private allFacts(): MemoryFact[] {
    return (
      this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts WHERE status IN ('active', 'pending', 'archived')`).all() as unknown as FactRow[]
    ).map(toFact);
  }

  // ------------------------------------------------------------ retrieval

  /** Keyword search, best first. For tools and quick lookups. */
  search(query: string, limit = 8, includeArchived = false): MemoryFact[] {
    return this.keywordCandidates(query, limit, includeArchived).map((c) => c.fact);
  }

  private keywordCandidates(query: string, limit: number, includeArchived: boolean): Array<{ fact: MemoryFact; bm25: number }> {
    const match = ftsQuery(query);
    if (!match) return [];
    const statuses = includeArchived ? "('active', 'archived')" : "('active')";
    try {
      const rows = this.db
        .prepare(
          `SELECT ${FACT_COLUMNS.split(', ').map((c) => `f.${c}`).join(', ')}, bm25(facts_fts) AS score
           FROM facts_fts JOIN facts f ON f.rowid = facts_fts.rowid
           WHERE facts_fts MATCH ? AND f.status IN ${statuses}
           ORDER BY score LIMIT ?`,
        )
        .all(match, limit) as unknown as Array<FactRow & { score: number }>;
      return rows.map((row) => ({ fact: toFact(row), bm25: row.score }));
    } catch (error) {
      logger.warn('memory', 'Keyword search failed', error);
      return [];
    }
  }

  /**
   * The facts most worth knowing for this query: semantic similarity (when
   * local embeddings are on), keyword match, recency, and strength, picked so
   * they are not near-duplicates, until the token budget is full.
   */
  async recall(query: string, options: RecallOptions = {}): Promise<MemoryFact[]> {
    const budget = options.budgetTokens ?? 500;
    const limit = options.limit ?? 8;
    const includeArchived = options.includeArchived ?? false;
    const now = this.now();

    const keyword = this.keywordCandidates(query, 40, includeArchived);
    const candidates = new Map<string, { fact: MemoryFact; kw: number; sem: number; vector: Float32Array | null }>();
    const bestBm25 = Math.min(0, ...keyword.map((k) => k.bm25));
    for (const { fact, bm25 } of keyword) {
      candidates.set(fact.id, { fact, kw: bestBm25 < 0 ? bm25 / bestBm25 : 0, sem: 0, vector: null });
    }

    const embedder = this.embedder;
    const queryVector = embedder && query.trim() ? (await embedder.embed([query]))?.[0] ?? null : null;
    if (embedder && queryVector) {
      const statuses = includeArchived ? "('active', 'archived')" : "('active')";
      const rows = this.db
        .prepare(`SELECT ${FACT_COLUMNS}, embedding FROM facts WHERE status IN ${statuses} AND embedding_model = ? AND embedding IS NOT NULL`)
        .all(embedder.model) as unknown as FactRow[];
      const scored = rows
        .map((row) => {
          const vector = fromBlob(row.embedding!);
          return { row, vector, sem: cosine(queryVector, vector) };
        })
        .sort((a, b) => b.sem - a.sem)
        .slice(0, 40);
      for (const { row, vector, sem } of scored) {
        const existing = candidates.get(row.id);
        if (existing) {
          existing.sem = sem;
          existing.vector = vector;
        } else {
          candidates.set(row.id, { fact: toFact(row), kw: 0, sem, vector });
        }
      }
    }

    const semantic = Boolean(queryVector);
    const ranked = [...candidates.values()]
      // Weak semantic matches with no shared words are noise.
      .filter((c) => c.kw > 0 || c.sem >= 0.45)
      .map((c) => {
        const since = Math.max(c.fact.updatedAt, c.fact.lastRecalledAt ?? 0);
        const recency = Math.exp(-Math.max(0, now - since) / (30 * DAY_MS));
        const held = strength(c.fact, now) / 100;
        const score = semantic
          ? 0.5 * Math.max(0, c.sem) + 0.25 * c.kw + 0.1 * recency + 0.15 * held
          : 0.65 * c.kw + 0.15 * recency + 0.2 * held;
        return { ...c, score };
      })
      .sort((a, b) => b.score - a.score);

    // Maximal marginal relevance: each pick trades relevance against
    // similarity to what is already picked.
    const picked: typeof ranked = [];
    let tokens = 0;
    const pool = ranked.slice(0, 30);
    while (pool.length && picked.length < limit) {
      let bestIndex = 0;
      let bestValue = -Infinity;
      pool.forEach((c, i) => {
        const overlap = Math.max(
          0,
          ...picked.map((p) => (c.vector && p.vector ? cosine(c.vector, p.vector) : wordOverlap(c.fact.content, p.fact.content))),
        );
        const value = 0.75 * c.score - 0.25 * overlap;
        if (value > bestValue) {
          bestValue = value;
          bestIndex = i;
        }
      });
      const [next] = pool.splice(bestIndex, 1);
      const cost = estimateTokens(next.fact.content) + 2;
      if (tokens + cost > budget) continue;
      tokens += cost;
      picked.push(next);
    }

    const facts = picked.map((p) => p.fact);
    if (options.markRecalled !== false && facts.length) this.markRecalled(facts.map((f) => f.id));
    return facts;
  }

  private markRecalled(ids: string[]): void {
    const now = this.now();
    this.transaction(() => {
      for (const id of ids) {
        this.db
          .prepare(
            "UPDATE facts SET last_recalled_at = ?, recall_count = recall_count + 1, status = CASE WHEN status = 'archived' THEN 'active' ELSE status END WHERE id = ?",
          )
          .run(now, id);
      }
    });
  }

  /** Facts similar to a candidate, for deciding whether it is new. */
  async similar(content: string, limit = 5): Promise<MemoryFact[]> {
    return this.recall(content, { limit, budgetTokens: 10_000, markRecalled: false, includeArchived: false });
  }

  /** Store vectors for facts that do not have one yet. */
  async embedFacts(ids?: string[]): Promise<number> {
    const embedder = this.embedder;
    if (!embedder) return 0;
    const rows = (
      ids
        ? ids.map((id) => this.db.prepare('SELECT id, content FROM facts WHERE id = ?').get(id)).filter(Boolean)
        : this.db
            .prepare("SELECT id, content FROM facts WHERE status IN ('active', 'pending') AND (embedding IS NULL OR embedding_model IS NOT ?) LIMIT 256")
            .all(embedder.model)
    ) as Array<{ id: string; content: string }>;
    if (!rows.length) return 0;
    const vectors = await embedder.embed(rows.map((r) => r.content));
    if (!vectors) return 0;
    this.transaction(() => {
      rows.forEach((row, i) => {
        this.db
          .prepare('UPDATE facts SET embedding = ?, embedding_model = ? WHERE id = ?')
          .run(toBlob(vectors[i]), embedder.model, row.id);
      });
    });
    return rows.length;
  }

  // ------------------------------------------------------- garbage collection

  /**
   * Archive facts that have faded, then the weakest past the cap. Archived
   * facts still come up when the user asks "do you remember…".
   */
  decay(now = this.now()): number {
    const active = this.list('active', 1_000_000);
    const weak = active.filter((f) => !f.pinned && f.source !== 'user' && strength(f, now) < ARCHIVE_BELOW);
    const rest = active
      .filter((f) => !weak.includes(f) && !f.pinned && f.source !== 'user')
      .sort((a, b) => strength(a, now) - strength(b, now));
    const overCap = Math.max(0, active.length - weak.length - MAX_ACTIVE_FACTS);
    const doomed = [...weak, ...rest.slice(0, overCap)];
    this.transaction(() => {
      for (const fact of doomed) {
        this.db.prepare("UPDATE facts SET status = 'archived' WHERE id = ?").run(fact.id);
      }
    });
    if (doomed.length) logger.info('memory', 'Archived faded memories', { count: doomed.length });
    return doomed.length;
  }

  /** Reclaim space after deletions. */
  optimize(): void {
    try {
      this.db.exec("INSERT INTO facts_fts(facts_fts) VALUES ('optimize'); PRAGMA optimize;");
    } catch (error) {
      logger.warn('memory', 'Optimize failed', error);
    }
  }

  // ----------------------------------------------------------------- core

  getCore(): Record<CoreSection, string> {
    const core = Object.fromEntries(CORE_SECTIONS.map((s) => [s, ''])) as Record<CoreSection, string>;
    for (const row of this.db.prepare('SELECT section, content FROM core_memory').all() as Array<{ section: string; content: string }>) {
      if ((CORE_SECTIONS as string[]).includes(row.section)) core[row.section as CoreSection] = row.content;
    }
    return core;
  }

  setCore(section: CoreSection, content: string): void {
    if (!CORE_SECTIONS.includes(section)) return;
    this.db
      .prepare(
        'INSERT INTO core_memory (section, content, updated_at) VALUES (?, ?, ?) ON CONFLICT(section) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at',
      )
      .run(section, content.trim().slice(0, 4000), this.now());
  }

  // ------------------------------------------------- sessions and messages

  /**
   * The conversation this moment belongs to. After SESSION_GAP_MS of quiet
   * a new one starts; `ended` names the one that just ended.
   */
  session(now = this.now()): { id: string; isNew: boolean; ended: string | null } {
    const id = this.currentSessionId ?? this.getMeta('current_session');
    const current = id ? this.getSession(id) : null;
    if (current && now - current.lastActiveAt < SESSION_GAP_MS) {
      this.currentSessionId = current.id;
      return { id: current.id, isNew: false, ended: null };
    }
    const next = nanoid(12);
    this.db.prepare('INSERT INTO sessions (id, started_at, last_active_at) VALUES (?, ?, ?)').run(next, now, now);
    this.setMeta('current_session', next);
    this.currentSessionId = next;
    return { id: next, isNew: true, ended: current?.id ?? null };
  }

  getSession(id: string): SessionInfo | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as
      | { id: string; started_at: number; last_active_at: number; rolling_summary: string; summarized_until: number; processed_at: number | null }
      | undefined;
    return row
      ? {
          id: row.id,
          startedAt: row.started_at,
          lastActiveAt: row.last_active_at,
          rollingSummary: row.rolling_summary,
          summarizedUntil: row.summarized_until,
          processedAt: row.processed_at,
        }
      : null;
  }

  saveMessage(message: StoredMessage): void {
    if (!message.content.trim()) return;
    this.db
      .prepare(
        'INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content',
      )
      .run(message.id, message.sessionId, message.role, message.content, message.createdAt);
    this.db
      .prepare('UPDATE sessions SET last_active_at = MAX(last_active_at, ?) WHERE id = ?')
      .run(message.createdAt, message.sessionId);
  }

  sessionMessages(sessionId: string, limit = 500): StoredMessage[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM (SELECT rowid AS seq, id, session_id, role, content, created_at FROM messages WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at, seq',
        )
        .all(sessionId, limit) as Array<{ id: string; session_id: string; role: string; content: string; created_at: number }>
    ).map((m) => ({ id: m.id, sessionId: m.session_id, role: m.role as StoredMessage['role'], content: m.content, createdAt: m.created_at }));
  }

  setRollingSummary(sessionId: string, summary: string, until: number): void {
    this.db
      .prepare('UPDATE sessions SET rolling_summary = ?, summarized_until = ? WHERE id = ?')
      .run(summary, until, sessionId);
  }

  /** Finished sessions not yet turned into episodes, oldest first. */
  unprocessedSessions(exceptId: string | null = this.currentSessionId): SessionInfo[] {
    const rows = this.db
      .prepare(
        `SELECT s.id FROM sessions s WHERE s.processed_at IS NULL AND s.id IS NOT ?
         AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id) ORDER BY s.started_at LIMIT 20`,
      )
      .all(exceptId) as Array<{ id: string }>;
    return rows.map((r) => this.getSession(r.id)!).filter(Boolean);
  }

  markProcessed(sessionId: string): void {
    this.db.prepare('UPDATE sessions SET processed_at = ? WHERE id = ?').run(this.now(), sessionId);
  }

  // ------------------------------------------------------------- episodes

  addEpisode(episode: Omit<MemoryEpisode, 'id'> & { sessionId: string }): MemoryEpisode {
    const id = nanoid();
    this.db
      .prepare(
        `INSERT INTO episodes (id, session_id, started_at, ended_at, summary, topics, mood, open_threads)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET summary = excluded.summary, topics = excluded.topics, mood = excluded.mood,
           open_threads = excluded.open_threads, ended_at = excluded.ended_at`,
      )
      .run(
        id,
        episode.sessionId,
        episode.startedAt,
        episode.endedAt,
        episode.summary,
        JSON.stringify(episode.topics),
        episode.mood,
        JSON.stringify(episode.openThreads),
      );
    const row = this.db.prepare('SELECT * FROM episodes WHERE session_id = ?').get(episode.sessionId) as unknown as EpisodeRow;
    return toEpisode(row);
  }

  episodes(limit = 20): MemoryEpisode[] {
    return (this.db.prepare('SELECT * FROM episodes ORDER BY ended_at DESC LIMIT ?').all(limit) as unknown as EpisodeRow[]).map(toEpisode);
  }

  searchEpisodes(query: string, limit = 3): MemoryEpisode[] {
    const match = ftsQuery(query);
    if (!match) return [];
    try {
      return (
        this.db
          .prepare(
            `SELECT e.* FROM episodes_fts JOIN episodes e ON e.rowid = episodes_fts.rowid
             WHERE episodes_fts MATCH ? ORDER BY bm25(episodes_fts) LIMIT ?`,
          )
          .all(match, limit) as unknown as EpisodeRow[]
      ).map(toEpisode);
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------- admin

  stats(): { active: number; archived: number; pending: number; episodes: number; messages: number } {
    const count = (sql: string, ...params: SQLInputValue[]) => (this.db.prepare(sql).get(...params) as { n: number }).n;
    return {
      active: count("SELECT COUNT(*) AS n FROM facts WHERE status = 'active'"),
      archived: count("SELECT COUNT(*) AS n FROM facts WHERE status = 'archived'"),
      pending: count("SELECT COUNT(*) AS n FROM facts WHERE status = 'pending'"),
      episodes: count('SELECT COUNT(*) AS n FROM episodes'),
      messages: count('SELECT COUNT(*) AS n FROM messages'),
    };
  }

  /** Everything, as plain data, for a backup file. Vectors are left out. */
  exportAll(): Record<string, unknown> {
    return {
      format: 'lyla-memory',
      version: 1,
      exportedAt: new Date(this.now()).toISOString(),
      core: this.getCore(),
      facts: (this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts ORDER BY created_at`).all() as unknown as FactRow[]).map(toFact),
      episodes: (this.db.prepare('SELECT * FROM episodes ORDER BY started_at').all() as unknown as EpisodeRow[]).map(toEpisode),
      messages: this.db.prepare('SELECT id, session_id, role, content, created_at FROM messages ORDER BY created_at').all(),
    };
  }

  /** Delete every memory, conversation, and episode. */
  wipe(): void {
    this.transaction(() => {
      this.db.exec('DELETE FROM facts; DELETE FROM messages; DELETE FROM episodes; DELETE FROM sessions; DELETE FROM core_memory; DELETE FROM forgotten;');
      this.db.exec("DELETE FROM meta WHERE key = 'current_session'");
    });
    this.currentSessionId = null;
    try {
      this.db.exec('VACUUM');
    } catch {
      // Space comes back on the next vacuum.
    }
    logger.info('memory', 'Wiped all memory');
  }

  // -------------------------------------------------------------- helpers

  /** Add to a day's usage totals for one purpose. Totals only, never content. */
  addUsage(day: string, purpose: UsagePurpose, d: UsageDelta): void {
    this.db
      .prepare(
        `INSERT INTO usage_daily (day, purpose, input_tokens, output_tokens, audio_ms, chars) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, purpose) DO UPDATE SET input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens, audio_ms = audio_ms + excluded.audio_ms,
           chars = chars + excluded.chars`,
      )
      .run(day, purpose, d.inputTokens ?? 0, d.outputTokens ?? 0, Math.round(d.audioMs ?? 0), d.chars ?? 0);
  }

  usageRows(fromDay: string): UsageRow[] {
    return this.db
      .prepare(
        `SELECT day, purpose, input_tokens AS inputTokens, output_tokens AS outputTokens, audio_ms AS audioMs, chars
         FROM usage_daily WHERE day >= ? ORDER BY day, purpose`,
      )
      .all(fromDay)
      .map((r) => ({ ...(r as unknown as UsageRow) }));
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  private transaction(fn: () => void): void {
    if (this.inTransaction) {
      fn();
      return;
    }
    this.inTransaction = true;
    this.db.exec('BEGIN');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  /**
   * Bring in memories from the JSON file earlier versions used. They were
   * all saved on request, so they come in as things to never forget. The
   * file is renamed afterwards so it is read only once.
   */
  private importLegacyJson(file: string): boolean {
    try {
      if (!fs.existsSync(file)) return false;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        entries?: Array<{ content?: string; importance?: number; createdAt?: number; updatedAt?: number }>;
      };
      const entries = (parsed.entries ?? []).filter((e) => typeof e.content === 'string' && e.content.trim());
      this.transaction(() => {
        for (const entry of entries) {
          const now = this.now();
          this.db
            .prepare(
              `INSERT INTO facts (id, content, kind, status, pinned, importance, source, created_at, updated_at)
               VALUES (?, ?, 'fact', 'active', 1, ?, 'imported', ?, ?)`,
            )
            .run(nanoid(), entry.content!.trim(), clamp(entry.importance ?? 70, 0, 100), entry.createdAt ?? now, entry.updatedAt ?? now);
        }
      });
      fs.renameSync(file, `${file}.migrated.bak`);
      logger.info('memory', 'Moved memories from the old JSON file', { count: entries.length, file });
      return true;
    } catch (error) {
      logger.warn('memory', 'Could not read the old memory file', error);
      return false;
    }
  }
}

function openDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    for (let v = version; v < SCHEMA.length; v++) {
      db.exec('BEGIN');
      try {
        db.exec(SCHEMA[v]);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return db;
  } catch (error) {
    // Release the file so it can be moved aside.
    db.close();
    throw error;
  }
}

const openStores = new Set<MemoryStore>();

/** Close every open memory database (app shutdown and tests). */
export function closeAllMemoryStores(): void {
  for (const store of [...openStores]) store.close();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Facts as prompt lines, newest knowledge first in the list order given. */
export function formatFacts(facts: MemoryFact[]): string {
  return facts.map((f) => `- ${f.content}`).join('\n');
}

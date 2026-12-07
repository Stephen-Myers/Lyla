import type { LLMProvider, LlmMessage } from '../ai/llm/provider';
import type { CoreSection, FactKind, MemoryConfig } from '../shared/types';
import { logger } from './logging';
import { CORE_SECTIONS, type MemoryStore, type SessionInfo, type StoredMessage } from './memory';
import { estimateTokens, wordOverlap } from './memoryText';

/** Most of a conversation sent to the model when summarizing it. */
const TRANSCRIPT_TOKENS = 12_000;
const FACT_KINDS: FactKind[] = ['fact', 'preference', 'person', 'goal', 'event', 'note'];

/** Ask a model for a reply and return its text. */
export async function completeText(llm: LLMProvider, messages: LlmMessage[], signal?: AbortSignal): Promise<string> {
  let text = '';
  for await (const event of llm.completeStream({ messages, signal })) {
    if (event.type === 'token' && event.token) text += event.token;
    if (event.type === 'error') throw new Error(event.error ?? 'Model error');
  }
  return text;
}

/** The first JSON object in a model's reply, or null. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(body.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The end of a conversation as "User: … / LYLA: …" lines, within a token budget. */
export function transcriptOf(messages: StoredMessage[], budgetTokens = TRANSCRIPT_TOKENS): string {
  const lines: string[] = [];
  let tokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.content === '[forgotten]') continue;
    const line = `${m.role === 'user' ? 'User' : 'LYLA'}: ${m.content.replace(/\s+/g, ' ').trim()}`;
    tokens += estimateTokens(line);
    if (tokens > budgetTokens) break;
    lines.unshift(line);
  }
  return lines.join('\n');
}

const EPISODE_PROMPT = `You maintain the long-term memory of LYLA, a personal desktop assistant.
Read the conversation and reply with one JSON object, nothing else:
{
  "summary": "2-4 sentences in the third person about what the user and LYLA talked about and did",
  "topics": ["short topic", "..."],
  "mood": "one or two words for the user's mood, or \\"\\"",
  "open_threads": ["things the user said they will do or want to come back to"],
  "facts": [
    {"content": "one durable fact about the user, written as a standalone sentence", "kind": "fact|preference|person|goal|event|note", "importance": 1-100, "sensitive": true|false}
  ],
  "core": [{"section": "about_you|relationship|goals", "content": "a short line worth always knowing"}]
}
Rules for facts:
- Only things that will still matter in a month: preferences, people and relationships, goals, projects, routines, important events.
- Not small talk, not what LYLA said, not one-off requests, not things already in the core notes.
- Write each fact so it makes sense alone ("The user's sister is named Ana", not "her name is Ana").
- sensitive is true for health, relationships, money, legal matters, or anything read from the user's screen.
- Importance: 80+ for identity, close people, and major goals; 50 for ordinary preferences; 20 for minor details.
Suggest core lines rarely, only for something central to who the user is or what they are working toward.
Use empty lists when there is nothing worth keeping.`;

const DEDUPE_PROMPT = `You keep LYLA's memory free of duplicates and contradictions.
For each new fact, compare it with the existing facts listed under it and choose:
- ADD: it is new information.
- NOOP: an existing fact already says this.
- UPDATE: it replaces an existing fact that is now out of date or contradicted (newer wins).
- MERGE: it and one existing fact belong together as one fact; give the combined sentence.
Reply with one JSON object, nothing else:
{"decisions": [{"index": 0, "action": "ADD|NOOP|UPDATE|MERGE", "target": "existing fact id or null", "content": "final sentence for UPDATE or MERGE"}]}`;

export interface LearnResult {
  episodes: number;
  added: number;
  pending: number;
  updated: number;
  skipped: number;
}

/**
 * Turns finished conversations into episodes and facts, keeps the rolling
 * summary of the current conversation, and lets old facts fade. Runs in the
 * background with a cheap model; the chat never waits for it.
 */
export class MemoryLearner {
  private running: Promise<LearnResult> | null = null;
  private summarizing = false;

  constructor(
    private store: MemoryStore,
    private getConfig: () => MemoryConfig,
    /** The model for background work, or null when none is configured (the mock brain). */
    private getLlm: () => LLMProvider | null,
    private onChange: (learning: boolean) => void = () => {},
  ) {}

  get busy(): boolean {
    return this.running !== null;
  }

  /** Process every finished session not yet learned from, then tidy up. */
  learnPending(): Promise<LearnResult> {
    this.running ??= this.learnAll().finally(() => {
      this.running = null;
      this.onChange(false);
    });
    return this.running;
  }

  private async learnAll(): Promise<LearnResult> {
    this.onChange(true);
    const total: LearnResult = { episodes: 0, added: 0, pending: 0, updated: 0, skipped: 0 };
    try {
      for (const session of this.store.unprocessedSessions()) {
        const result = await this.learnSession(session);
        total.episodes += result.episodes;
        total.added += result.added;
        total.pending += result.pending;
        total.updated += result.updated;
        total.skipped += result.skipped;
      }
      this.store.decay();
      await this.store.embedFacts();
      this.store.optimize();
    } catch (error) {
      logger.warn('memory', 'Learning pass failed; it will try again later', error);
    }
    if (total.episodes) logger.info('memory', 'Learned from conversations', total);
    return total;
  }

  /** Summarize one session into an episode and learn its facts. */
  async learnSession(session: SessionInfo): Promise<LearnResult> {
    const result: LearnResult = { episodes: 0, added: 0, pending: 0, updated: 0, skipped: 0 };
    const messages = this.store.sessionMessages(session.id);
    const userText = messages.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
    const llm = this.getLlm();
    // Nothing worth an episode ("hi", a single command).
    if (userText.trim().length < 40 || !llm) {
      this.store.markProcessed(session.id);
      return result;
    }

    const core = this.store.getCore();
    const coreText = CORE_SECTIONS.map((s) => `${s}: ${core[s] || '(empty)'}`).join('\n');
    const reply = await completeText(llm, [
      { role: 'system', content: EPISODE_PROMPT },
      { role: 'user', content: `Core notes already known:\n${coreText}\n\nConversation:\n${transcriptOf(messages)}` },
    ]);
    const parsed = parseJsonObject(reply);
    if (!parsed) throw new Error('The model did not return JSON for the episode');

    const lastAt = messages.at(-1)?.createdAt ?? session.lastActiveAt;
    const episode = this.store.addEpisode({
      sessionId: session.id,
      startedAt: messages[0]?.createdAt ?? session.startedAt,
      endedAt: lastAt,
      summary: String(parsed.summary ?? '').trim() || 'A short conversation.',
      topics: stringList(parsed.topics).slice(0, 8),
      mood: String(parsed.mood ?? '').trim().slice(0, 40),
      openThreads: stringList(parsed.open_threads).slice(0, 6),
    });
    result.episodes = 1;

    const policy = this.getConfig().savePolicy;
    const candidates = factList(parsed.facts);
    await this.applyFacts(llm, candidates, episode.id, policy, result);

    for (const line of coreList(parsed.core)) {
      if (this.store.getCore()[line.section].toLowerCase().includes(line.content.toLowerCase())) continue;
      if (this.store.learn({ content: line.content, kind: 'note', importance: 80, coreSection: line.section, episodeId: episode.id }, policy)) {
        result.pending += 1;
      }
    }

    this.store.markProcessed(session.id);
    return result;
  }

  /** Add new facts, and settle ones that resemble existing facts with a second call. */
  private async applyFacts(
    llm: LLMProvider,
    candidates: CandidateFact[],
    episodeId: string,
    policy: MemoryConfig['savePolicy'],
    result: LearnResult,
  ): Promise<void> {
    const withNeighbors: Array<{ candidate: CandidateFact; neighbors: Awaited<ReturnType<MemoryStore['similar']>> }> = [];
    for (const candidate of candidates) {
      if (this.store.isForgotten(candidate.content)) {
        result.skipped += 1;
        continue;
      }
      const neighbors = await this.store.similar(candidate.content, 5);
      // Practically the same words: it is already known.
      const same = neighbors.find((n) => wordOverlap(n.content, candidate.content) >= 0.85);
      if (same) {
        this.store.reinforce(same.id, candidate.importance);
        result.skipped += 1;
      } else if (!neighbors.length) {
        this.count(this.store.learn({ ...candidate, episodeId }, policy), result);
      } else {
        withNeighbors.push({ candidate, neighbors });
      }
    }
    if (!withNeighbors.length) return;

    const listing = withNeighbors
      .map(
        ({ candidate, neighbors }, index) =>
          `New fact ${index}: ${candidate.content}\n${neighbors.map((n) => `  existing ${n.id}: ${n.content}`).join('\n')}`,
      )
      .join('\n\n');
    let decisions: Array<{ index: number; action: string; target: string | null; content: string }> = [];
    try {
      const parsed = parseJsonObject(
        await completeText(llm, [
          { role: 'system', content: DEDUPE_PROMPT },
          { role: 'user', content: listing },
        ]),
      );
      decisions = Array.isArray(parsed?.decisions) ? (parsed.decisions as typeof decisions) : [];
    } catch (error) {
      logger.warn('memory', 'Duplicate check failed; adding the new facts as they are', error);
    }

    withNeighbors.forEach(({ candidate, neighbors }, index) => {
      const decision = decisions.find((d) => Number(d?.index) === index);
      const action = String(decision?.action ?? 'ADD').toUpperCase();
      const target = neighbors.find((n) => n.id === decision?.target);
      const content = typeof decision?.content === 'string' && decision.content.trim() ? decision.content.trim() : candidate.content;
      if (action === 'NOOP' && target) {
        this.store.reinforce(target.id, candidate.importance);
        result.skipped += 1;
      } else if ((action === 'UPDATE' || action === 'MERGE') && target && !target.pinned) {
        const next = this.store.supersede(target.id, { ...candidate, content, episodeId }, policy);
        if (next?.status === 'active') result.updated += 1;
        else this.count(next, result);
      } else {
        this.count(this.store.learn({ ...candidate, episodeId }, policy), result);
      }
    });
  }

  private count(fact: ReturnType<MemoryStore['learn']>, result: LearnResult): void {
    if (!fact) result.skipped += 1;
    else if (fact.status === 'pending') result.pending += 1;
    else result.added += 1;
  }

  /**
   * Fold messages that slid out of the context window into the session's
   * running summary, so the model still knows what was said earlier today.
   */
  async updateRollingSummary(sessionId: string, dropped: StoredMessage[]): Promise<void> {
    const llm = this.getLlm();
    if (!llm || this.summarizing || !dropped.length) return;
    this.summarizing = true;
    try {
      const session = this.store.getSession(sessionId);
      if (!session) return;
      const fresh = dropped.filter((m) => m.createdAt > session.summarizedUntil);
      if (!fresh.length) return;
      const summary = await completeText(llm, [
        {
          role: 'system',
          content:
            'Update the running summary of a conversation between the user and LYLA. Keep names, decisions, open questions, and anything the user asked LYLA to do. At most 150 words. Reply with the summary only.',
        },
        {
          role: 'user',
          content: `Summary so far:\n${session.rollingSummary || '(none)'}\n\nMessages to add:\n${transcriptOf(fresh, 6000)}`,
        },
      ]);
      if (summary.trim()) this.store.setRollingSummary(sessionId, summary.trim(), fresh.at(-1)!.createdAt);
    } catch (error) {
      logger.warn('memory', 'Could not update the conversation summary', error);
    } finally {
      this.summarizing = false;
    }
  }
}

interface CandidateFact {
  content: string;
  kind: FactKind;
  importance: number;
  sensitive: boolean;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v).trim()).filter(Boolean) : [];
}

function factList(value: unknown): CandidateFact[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object')
    .map((v) => ({
      content: String(v.content ?? '').trim(),
      kind: (FACT_KINDS as string[]).includes(String(v.kind)) ? (v.kind as FactKind) : 'fact',
      importance: Number.isFinite(Number(v.importance)) ? Number(v.importance) : 50,
      sensitive: v.sensitive === true,
    }))
    .filter((f) => f.content.length >= 8 && f.content.length <= 300)
    .slice(0, 15);
}

function coreList(value: unknown): Array<{ section: CoreSection; content: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object')
    .map((v) => ({ section: String(v.section) as CoreSection, content: String(v.content ?? '').trim() }))
    .filter((v) => CORE_SECTIONS.includes(v.section) && v.content.length >= 4 && v.content.length <= 200)
    .slice(0, 3);
}

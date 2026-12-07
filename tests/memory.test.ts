import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../config/defaults';
import type { LLMProvider, LlmCompletionRequest, LlmMessage, LlmStreamEvent } from '../ai/llm/provider';
import { LylaAssistant } from '../core/assistant';
import { MemoryLearner, parseJsonObject, transcriptOf } from '../core/consolidation';
import type { Embedder } from '../core/embeddings';
import { closeAllMemoryStores, MemoryStore, SESSION_GAP_MS, strength } from '../core/memory';
import { fingerprint, ftsQuery, keyWords } from '../core/memoryText';
import type { ChatMessage, MemoryConfig } from '../shared/types';

const tempDirs: string[] = [];
function dbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyla-mem-'));
  tempDirs.push(dir);
  return path.join(dir, 'lyla.db');
}

afterEach(() => {
  closeAllMemoryStores();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60_000;

/** A clock tests can move. */
function clock(start = Date.UTC(2026, 11, 1, 12)) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

/** Embeds by topic words, so "coffee" and "espresso" land close without sharing a word. */
const topicEmbedder: Embedder = {
  model: 'test-topics',
  async embed(texts) {
    const axes = [/coffee|espresso|latte|roast/i, /sister|brother|family|ana/i, /japanese|language|learn/i];
    return texts.map((t) => {
      const v = Float32Array.from([...axes.map((a): number => (a.test(t) ? 1 : 0)), 0.05]);
      const len = Math.hypot(...v);
      return v.map((x) => x / len);
    });
  },
};

/** A model that answers from a script, chosen by the system prompt. */
function scriptedLlm(answer: (system: string, user: string) => string): LLMProvider & { calls: LlmMessage[][] } {
  const calls: LlmMessage[][] = [];
  return {
    id: 'scripted',
    calls,
    async *completeStream(request: LlmCompletionRequest): AsyncGenerator<LlmStreamEvent> {
      calls.push(request.messages);
      const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
      const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
      yield { type: 'token', token: answer(system, user) };
      yield { type: 'done' };
    },
  };
}

const memoryConfig = (patch: Partial<MemoryConfig> = {}): MemoryConfig => ({ ...DEFAULT_CONFIG.memory, ...patch });

describe('memory text helpers', () => {
  it('ignores filler words and order in fingerprints', () => {
    expect(fingerprint('The user likes dark roast coffee')).toBe(fingerprint('coffee: dark roast, likes'));
    expect(keyWords('What is my sister called?')).toEqual(['sister', 'called']);
  });

  it('never passes raw user text as full-text syntax', () => {
    // Operators and quotes become plain quoted words.
    expect(ftsQuery('NEAR(") OR *')).toBe('"near"');
    expect(ftsQuery('?! ...')).toBeNull();
    expect(ftsQuery('coffee "quoted" AND tea')).toBe('"coffee" OR "quoted" OR "tea"');
  });

  it('reads JSON out of a chatty model reply', () => {
    expect(parseJsonObject('Sure! ```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parseJsonObject('no json here')).toBeNull();
  });
});

describe('memory store', () => {
  it('finds facts by keyword, and forgets them for good', () => {
    const store = new MemoryStore(dbPath());
    store.remember('Likes dark roast coffee');
    store.remember("Sister's name is Ana");
    expect(store.search('what coffee do I like?').map((f) => f.content)).toEqual(['Likes dark roast coffee']);

    const removed = store.forget('coffee');
    expect(removed).toHaveLength(1);
    expect(store.search('coffee')).toEqual([]);
    // Learning it again from an old conversation is refused.
    expect(store.learn({ content: 'Likes dark roast coffee' }, 'auto')).toBeNull();
    // Asking to remember it again on purpose works.
    expect(store.remember('Likes dark roast coffee').content).toBe('Likes dark roast coffee');
  });

  it('holds learned facts for approval according to the save policy', () => {
    const store = new MemoryStore(dbPath());
    expect(store.learn({ content: 'Plays guitar on weekends' }, 'auto')?.status).toBe('active');
    expect(store.learn({ content: 'Has a doctor appointment Friday', sensitive: true }, 'auto')?.status).toBe('active');
    expect(store.learn({ content: 'Has asthma and uses an inhaler', sensitive: true }, 'ask-sensitive')?.status).toBe('pending');
    expect(store.learn({ content: 'Works as a nurse in Leeds' }, 'ask-sensitive')?.status).toBe('active');
    expect(store.learn({ content: 'Prefers mornings for deep work' }, 'ask')?.status).toBe('pending');
    expect(store.pending()).toHaveLength(2);
  });

  it('adds an approved core suggestion to its section', () => {
    const store = new MemoryStore(dbPath());
    store.setCore('goals', 'Ship LYLA v1');
    const suggestion = store.learn({ content: 'Learn conversational Japanese', coreSection: 'goals' }, 'auto')!;
    expect(suggestion.status).toBe('pending');
    store.approve(suggestion.id);
    expect(store.getCore().goals).toBe('Ship LYLA v1\nLearn conversational Japanese');
    expect(store.pending()).toEqual([]);
  });

  it('scrubs forgotten words from saved conversations and episode summaries', () => {
    const store = new MemoryStore(dbPath());
    const { id } = store.session();
    store.saveMessage({ id: 'm1', sessionId: id, role: 'user', content: 'My ex is called Sam', createdAt: Date.now() });
    store.saveMessage({ id: 'm2', sessionId: id, role: 'user', content: 'What time is it?', createdAt: Date.now() + 1 });
    store.addEpisode({
      sessionId: id,
      startedAt: 0,
      endedAt: 1,
      summary: 'They talked about the weather. The user mentioned Sam. They planned a walk.',
      topics: [],
      mood: '',
      openThreads: [],
    });
    store.forget('Sam');
    expect(store.sessionMessages(id).map((m) => m.content)).toEqual(['[forgotten]', 'What time is it?']);
    expect(store.episodes()[0].summary).toBe('They talked about the weather. They planned a walk.');
  });

  it('lets learned facts fade into the archive, but never pinned ones', () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    const minor = store.learn({ content: 'Watched a cooking video', importance: 20 }, 'auto')!;
    const told = store.remember('Allergic to peanuts');
    const major = store.learn({ content: 'Is training for a marathon', importance: 90 }, 'auto')!;

    time.advance(200 * DAY);
    expect(store.decay()).toBe(1);
    expect(store.getFact(minor.id)!.status).toBe('archived');
    expect(store.getFact(told.id)!.status).toBe('active');
    expect(store.getFact(major.id)!.status).toBe('active');
    expect(strength(store.getFact(told.id)!, time.now())).toBe(70);

    // Archived facts still answer "do you remember…", and come back when recalled.
    expect(store.search('cooking video')).toEqual([]);
    expect(store.search('cooking video', 5, true)).toHaveLength(1);
  });

  it('recalling a fact slows its fading', async () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    const fact = store.learn({ content: 'Likes hiking', importance: 50 }, 'auto')!;
    time.advance(60 * DAY);
    const before = strength(store.getFact(fact.id)!, time.now() + 60 * DAY);
    await store.recall('hiking');
    const after = strength(store.getFact(fact.id)!, time.now() + 60 * DAY);
    expect(after).toBeGreaterThan(before);
  });

  it('starts a new session after a quiet gap and lists the finished one for learning', () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    const first = store.session();
    expect(first.isNew).toBe(true);
    store.saveMessage({ id: 'a', sessionId: first.id, role: 'user', content: 'hello', createdAt: time.now() });
    time.advance(10 * 60_000);
    expect(store.session().id).toBe(first.id);
    time.advance(SESSION_GAP_MS + 1);
    const second = store.session();
    expect(second).toMatchObject({ isNew: true, ended: first.id });
    expect(store.unprocessedSessions().map((s) => s.id)).toEqual([first.id]);
  });

  it('exports and wipes everything', () => {
    const store = new MemoryStore(dbPath());
    store.remember('Likes tea');
    store.setCore('about_you', 'Lives in Leeds');
    const exported = store.exportAll() as { facts: unknown[]; core: Record<string, string> };
    expect(exported.facts).toHaveLength(1);
    expect(exported.core.about_you).toBe('Lives in Leeds');
    store.wipe();
    expect(store.stats()).toEqual({ active: 0, archived: 0, pending: 0, episodes: 0, messages: 0 });
    expect(store.getCore().about_you).toBe('');
  });
});

describe('recall', () => {
  it('finds facts by meaning when embeddings are on', async () => {
    const store = new MemoryStore(dbPath());
    store.setEmbedder(topicEmbedder);
    store.remember('Likes dark roast coffee');
    store.remember("Sister's name is Ana");
    await store.embedFacts();
    const hits = await store.recall('should I get an espresso?');
    expect(hits.map((f) => f.content)).toEqual(['Likes dark roast coffee']);
  });

  it('skips near-duplicates and stays within the token budget', async () => {
    const store = new MemoryStore(dbPath());
    store.remember('Likes dark roast coffee in the morning');
    store.remember('Likes dark roast coffee in the morning, black');
    store.remember('Drinks coffee from a blue mug');
    const hits = await store.recall('coffee', { limit: 2 });
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.content)).toContain('Drinks coffee from a blue mug');

    const tight = await store.recall('coffee', { budgetTokens: 12 });
    expect(tight).toHaveLength(1);
  });
});

describe('learning from conversations', () => {
  function conversation(store: MemoryStore, time: ReturnType<typeof clock>, lines: string[]) {
    const { id } = store.session();
    lines.forEach((content, i) =>
      store.saveMessage({ id: `${id}-${i}`, sessionId: id, role: i % 2 ? 'assistant' : 'user', content, createdAt: time.now() + i }),
    );
    time.advance(SESSION_GAP_MS + 60_000);
    store.session();
    return id;
  }

  it('turns a finished conversation into an episode and facts', async () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    const llm = scriptedLlm(() =>
      JSON.stringify({
        summary: 'The user talked about starting Japanese lessons.',
        topics: ['Japanese'],
        mood: 'excited',
        open_threads: ['book a first lesson'],
        facts: [
          { content: 'The user is learning Japanese', kind: 'goal', importance: 80, sensitive: false },
          { content: 'The user has anxiety about speaking', kind: 'fact', importance: 60, sensitive: true },
        ],
        core: [{ section: 'goals', content: 'Learn Japanese' }],
      }),
    );
    const learner = new MemoryLearner(store, () => memoryConfig({ savePolicy: 'ask-sensitive' }), () => llm);
    const session = conversation(store, time, [
      'I signed up for Japanese lessons today, starting next week!',
      'That is great news.',
      'I am nervous about speaking out loud though.',
    ]);

    const result = await learner.learnPending();
    expect(result).toMatchObject({ episodes: 1, added: 1, pending: 2 });
    expect(store.episodes()[0]).toMatchObject({ summary: 'The user talked about starting Japanese lessons.', mood: 'excited', openThreads: ['book a first lesson'] });
    expect(store.list().map((f) => f.content)).toEqual(['The user is learning Japanese']);
    expect(store.pending().map((f) => f.content).sort()).toEqual(['Learn Japanese', 'The user has anxiety about speaking']);
    expect(store.getSession(session)!.processedAt).not.toBeNull();
    // Done once: nothing left to learn.
    expect((await learner.learnPending()).episodes).toBe(0);
  });

  it('settles duplicates and contradictions with the model instead of storing twice', async () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    const oldCity = store.learn({ content: 'The user lives in Leeds city centre' }, 'auto')!;
    const coffee = store.learn({ content: 'The user drinks coffee every morning' }, 'auto')!;
    const llm = scriptedLlm((system, user) => {
      if (system.includes('free of duplicates')) {
        const index = (text: string) => Number(user.match(new RegExp(`New fact (\\d+): ${text}`))?.[1]);
        return JSON.stringify({
          decisions: [
            { index: index('The user lives in York city centre now'), action: 'UPDATE', target: oldCity.id, content: 'The user lives in York city centre' },
            { index: index('The user has coffee each morning'), action: 'NOOP', target: coffee.id },
          ],
        });
      }
      return JSON.stringify({
        summary: 'Moving house and morning routines.',
        facts: [
          { content: 'The user lives in York city centre now', importance: 80 },
          { content: 'The user has coffee each morning', importance: 40 },
        ],
      });
    });
    const learner = new MemoryLearner(store, () => memoryConfig({ savePolicy: 'auto' }), () => llm);
    conversation(store, time, ['I finally moved to York last week, and the coffee every morning keeps me going']);

    const result = await learner.learnPending();
    expect(result).toMatchObject({ updated: 1, skipped: 1, added: 0 });
    expect(store.list().map((f) => f.content).sort()).toEqual(['The user drinks coffee every morning', 'The user lives in York city centre']);
    expect(store.getFact(oldCity.id)!.status).toBe('superseded');
  });

  it('does not learn a fact the user made it forget', async () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    store.forgetIds([store.remember('The user owes Tom money').id]);
    const llm = scriptedLlm(() => JSON.stringify({ summary: 'Money talk.', facts: [{ content: 'The user owes Tom money', importance: 60 }] }));
    const learner = new MemoryLearner(store, () => memoryConfig({ savePolicy: 'auto' }), () => llm);
    conversation(store, time, ['Remind me that I still owe Tom money for the concert tickets']);
    expect(await learner.learnPending()).toMatchObject({ added: 0, skipped: 1 });
    expect(store.list()).toEqual([]);
  });

  it('skips tiny conversations and works without a model', async () => {
    const time = clock();
    const store = new MemoryStore(dbPath(), { now: time.now });
    const learner = new MemoryLearner(store, () => memoryConfig(), () => null);
    conversation(store, time, ['hi', 'Hello!']);
    expect((await learner.learnPending()).episodes).toBe(0);
    expect(store.unprocessedSessions()).toEqual([]);
  });

  it('folds older messages into a running summary', async () => {
    const store = new MemoryStore(dbPath());
    const { id } = store.session();
    const messages = Array.from({ length: 6 }, (_, i) => ({
      id: `m${i}`,
      sessionId: id,
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: `message ${i}`,
      createdAt: 1000 + i,
    }));
    messages.forEach((m) => store.saveMessage(m));
    const llm = scriptedLlm(() => 'They discussed six things.');
    await new MemoryLearner(store, () => memoryConfig(), () => llm).updateRollingSummary(id, messages);
    expect(store.getSession(id)).toMatchObject({ rollingSummary: 'They discussed six things.', summarizedUntil: 1005 });
    expect(transcriptOf(messages)).toContain('User: message 0\nLYLA: message 1');
  });
});

describe('assistant memory', () => {
  function assistantAt(memoryPath: string) {
    return new LylaAssistant(structuredClone(DEFAULT_CONFIG), { memoryPath });
  }

  it('saves the conversation and shows it again after a quick restart', async () => {
    const memoryPath = dbPath();
    const first = assistantAt(memoryPath);
    await first.chat('Hello there, LYLA');
    first.stopServices();
    closeAllMemoryStores();

    const second = assistantAt(memoryPath);
    (second as unknown as { restoreSession: () => void }).restoreSession();
    const restored = second.getSnapshot().messages.map((m) => m.role);
    expect(restored[0]).toBe('user');
    expect(restored).toContain('assistant');
    second.stopServices();
  });

  it('keeps recent turns within a token budget and shrinks old tool results', () => {
    const assistant = assistantAt(dbPath());
    const internals = assistant as unknown as {
      messages: ChatMessage[];
      buildLlmMessages: (system: string) => LlmMessage[];
    };
    const big = 'y'.repeat(4000);
    internals.messages = [
      { id: '0', role: 'user', content: 'look at my screen', timestamp: 1, status: 'complete' },
      { id: '1', role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'capture_screen', arguments: '{}' }], timestamp: 2, status: 'complete' },
      { id: '2', role: 'tool', content: big, toolCallId: 't1', toolName: 'capture_screen', timestamp: 3, status: 'complete' },
      { id: '3', role: 'assistant', content: 'I see code.', timestamp: 4, status: 'complete' },
      { id: '4', role: 'user', content: 'thanks', timestamp: 5, status: 'complete' },
    ];
    const history = internals.buildLlmMessages('sys').slice(1);
    const tool = history.find((m) => m.role === 'tool')!;
    expect(tool.content.length).toBeLessThan(300);
    expect(tool.content).toMatch(/shortened/);

    internals.messages = Array.from({ length: 40 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? 'assistant' : 'user',
      content: `turn ${i} ${'z'.repeat(1000)}`,
      timestamp: i,
      status: 'complete',
    })) as ChatMessage[];
    const window = internals.buildLlmMessages('sys').slice(1);
    expect(window.length).toBeLessThan(40);
    expect(window.at(-1)!.content).toMatch(/^turn 39/);
  });

  it('puts core notes in the stable prompt and relevant facts in the per-turn part', async () => {
    const memoryPath = dbPath();
    const assistant = assistantAt(memoryPath);
    const store = (assistant as unknown as { memory: MemoryStore }).memory;
    store.setCore('about_you', 'Name is Stephen; builds LYLA');
    store.remember('Likes dark roast coffee');
    const internals = assistant as unknown as {
      messages: ChatMessage[];
      memoryContext: (signal: AbortSignal) => Promise<{ core: string; volatile: string }>;
    };
    internals.messages = [{ id: 'u', role: 'user', content: 'Any coffee ideas?', timestamp: Date.now(), status: 'complete' }];
    const context = await internals.memoryContext(new AbortController().signal);
    expect(context.core).toContain('Name is Stephen');
    expect(context.volatile).toContain('Likes dark roast coffee');
    expect(assistant.brainSnapshot().used.map((f) => f.content)).toEqual(['Likes dark roast coffee']);
    assistant.stopServices();
  });

  it('answers Brain panel requests', async () => {
    const assistant = assistantAt(dbPath());
    const store = (assistant as unknown as { memory: MemoryStore }).memory;
    const fact = store.learn({ content: 'Thinking about adopting a cat', sensitive: true }, 'ask-sensitive')!;
    expect(assistant.brainSnapshot().pending).toHaveLength(1);
    await assistant.handleBrain({ action: 'approve', id: fact.id });
    expect(assistant.brainSnapshot().stats.active).toBe(1);
    await assistant.handleBrain({ action: 'pin', id: fact.id, pinned: true });
    expect(store.getFact(fact.id)!.pinned).toBe(true);
    await assistant.handleBrain({ action: 'forget', id: fact.id });
    expect(assistant.brainSnapshot().stats.active).toBe(0);
    assistant.stopServices();
  });
});

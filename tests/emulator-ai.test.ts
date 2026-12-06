import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, mergeConfig } from '../config/defaults';
import type { LlmConfig, LylaConfig, PluginActionResult } from '../shared/types';
import { MockLlmProvider, type LLMProvider, type LlmCompletionRequest, type LlmStreamEvent } from '../ai/llm/provider';
import type { VisionProvider, VisionAnalysisRequest } from '../vision/understand/provider';
import { ToolRegistry, type ToolContext } from '../tools/types';
import { PluginHost } from '../core/plugins/host';
import type { PluginSource } from '../core/plugins/store';
import type { PluginContext, PluginNotification } from '../plugin-sdk';
import { EmulatorAiPlugin } from '../plugins/emulator-ai/src/plugin';
import { DEFAULT_SETTINGS } from '../plugins/emulator-ai/src/settings';
import { parseDecision } from '../plugins/emulator-ai/src/director';
import { findGameSheet, findMenu, parseGameSheets } from '../plugins/emulator-ai/src/games';
import type { EmulatorAiSettings } from '../plugins/emulator-ai/src/types';
import { EmulatorAiClient, EmulatorAiError, validateRunStart } from '../plugins/emulator-ai/src/client';
import { MockEmulatorAi, PNG_1X1_BASE64 } from '../plugins/emulator-ai/src/mock/server';
import {
  digestEvents,
  looksLikeRawControllerInput,
  matchProfile,
  messageSimilarity,
} from '../plugins/emulator-ai/src/analysis';
import { emulatorAiMockRouter } from '../plugins/emulator-ai/src/mockIntents';
import { registerMockIntentRouter } from '../ai/llm/provider';
import { buildUrl, ENDPOINTS, isLoopbackUrl } from '../plugins/emulator-ai/src/endpoints';

// ---------- Harness ----------

class ScriptedLlm implements LLMProvider {
  readonly id = 'scripted';
  calls: LlmCompletionRequest[] = [];
  constructor(public reply: string) {}
  async *completeStream(request: LlmCompletionRequest): AsyncGenerator<LlmStreamEvent> {
    this.calls.push(request);
    yield { type: 'token', token: this.reply };
    yield { type: 'done' };
  }
}

class FakeVision implements VisionProvider {
  readonly id = 'fake-vision';
  readonly model = 'llava';
  requests: VisionAnalysisRequest[] = [];
  async analyze(request: VisionAnalysisRequest) {
    this.requests.push(request);
    return {
      reading: {
        contentType: 'other' as const,
        subject: 'game',
        title: '',
        visibleText: ['OAK: Welcome!'],
        visualElements: [],
        summary: 'Professor Oak is talking in his lab.',
        confidence: 0.9,
      },
      source: 'model' as const,
      providerId: this.id,
      model: this.model,
    };
  }
}

interface Harness {
  mock: MockEmulatorAi;
  plugin: EmulatorAiPlugin;
  notifications: PluginNotification[];
  llm: ScriptedLlm;
  vision: FakeVision;
  ctx: PluginContext;
  clock: { now: number };
  config: LylaConfig;
  persisted: unknown[];
}

function harness(
  overrides: {
    llm?: Partial<LlmConfig>;
    emulator?: Partial<EmulatorAiSettings>;
    supervision?: Partial<EmulatorAiSettings['supervision']>;
    mock?: ConstructorParameters<typeof MockEmulatorAi>[0];
    llmReply?: string;
  } = {},
): Harness {
  const mock = new MockEmulatorAi(overrides.mock);
  const base = structuredClone(DEFAULT_CONFIG);
  const config = mergeConfig({
    ...base,
    llm: { ...base.llm, provider: 'ollama', model: 'llama3.2', ...overrides.llm },
  });
  const settings: EmulatorAiSettings = {
    ...DEFAULT_SETTINGS,
    token: 'test-token',
    ...overrides.emulator,
    supervision: { ...DEFAULT_SETTINGS.supervision, ...overrides.supervision },
  };
  const notifications: PluginNotification[] = [];
  const llm = new ScriptedLlm(overrides.llmReply ?? 'Open the menu with START and check the bag.');
  const vision = new FakeVision();
  const clock = { now: 1_000_000 };
  const persisted: unknown[] = [];
  const quiet = () => {};
  const ctx: PluginContext = {
    pluginId: 'emulator-ai',
    apiVersion: 1,
    logger: { debug: quiet, info: quiet, warn: quiet, error: quiet },
    getSettings: () => structuredClone(settings),
    saveSettings: (next) => persisted.push(next),
    getLlmConfig: () => config.llm,
    getVisionConfig: () => config.vision,
    createLlm: () => llm,
    createVision: () => vision,
    notify: (n) => notifications.push(n),
    snapshotChanged: quiet,
    registerMockIntentRouter: registerMockIntentRouter,
  };
  const plugin = new EmulatorAiPlugin(ctx, {
    fetch: mock.fetch,
    autoTimers: false,
    now: () => clock.now,
  });
  return { mock, plugin, notifications, llm, vision, ctx, clock, config, persisted };
}

const toolCtx = (answer = true): ToolContext & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    confirm: async (message) => {
      asked.push(message);
      return answer;
    },
  };
};

async function runTool(h: Harness, name: string, args: unknown, ctx: ToolContext = toolCtx()) {
  const tool = h.plugin.tools().find((t) => t.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  const parsed = tool.inputSchema.parse(args);
  return tool.execute(parsed, ctx);
}

async function startRun(h: Harness, game = 'firered') {
  await h.plugin.pollOnce();
  const result = await runTool(h, 'emulator_ai_start_run', { game });
  expect(result.ok).toBe(true);
  await h.plugin.pollOnce();
}

// ---------- Endpoints ----------

describe('endpoint mapping', () => {
  it('builds URLs under /api/v1 and tolerates a base URL that already has the prefix', () => {
    expect(buildUrl('http://127.0.0.1:8765', ENDPOINTS.status.path)).toBe('http://127.0.0.1:8765/api/v1/status');
    expect(buildUrl('http://127.0.0.1:8765/api/v1/', '/events', { after: 3, limit: 10 })).toBe(
      'http://127.0.0.1:8765/api/v1/events?after=3&limit=10',
    );
  });

  it('only accepts loopback addresses', () => {
    expect(isLoopbackUrl('http://127.0.0.1:8765')).toBe(true);
    expect(isLoopbackUrl('http://localhost:8765')).toBe(true);
    expect(isLoopbackUrl('http://192.168.1.10:8765')).toBe(false);
    expect(isLoopbackUrl('not a url')).toBe(false);
  });
});

// ---------- Connection and authentication ----------

describe('connection and authentication', () => {
  it('connects, discovers capabilities, and loads profiles', async () => {
    const h = harness();
    await h.plugin.pollOnce();
    const snap = h.plugin.getSnapshot();
    expect(snap.connection).toBe('connected');
    expect(snap.apiVersion).toBe('v1');
    expect(snap.modes).toEqual(['agent', 'team']);
    expect(snap.profiles.map((p) => p.gameCode)).toContain('BPRE');
    expect(h.mock.requests.every((r) => r.path === '/health' || r.auth === 'Bearer test-token')).toBe(true);
    expect(h.mock.requests.find((r) => r.path === '/health')?.auth).toBeNull();
  });

  it('reports unauthorized when the token is wrong', async () => {
    const h = harness({ emulator: { token: 'wrong' } });
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('unauthorized');
  });

  it('does not send requests when the token is missing', async () => {
    const h = harness({ emulator: { token: '' } });
    await h.plugin.pollOnce();
    const snap = h.plugin.getSnapshot();
    expect(snap.connection).toBe('disconnected');
    expect(snap.connectionDetail).toMatch(/token/i);
    expect(h.mock.requests.filter((r) => r.path !== '/health')).toHaveLength(0);
  });

  it('refuses a non-loopback address', async () => {
    const h = harness({ emulator: { baseUrl: 'http://10.0.0.5:8765' } });
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('disconnected');
    expect(h.mock.requests).toHaveLength(0);
  });

  it('marks an unsupported API version as incompatible', async () => {
    const h = harness({ mock: { apiVersion: 'v2' } });
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('incompatible');
  });
});

// ---------- Disconnection and recovery ----------

describe('disconnection and recovery', () => {
  it('backs off while Emulator AI is down and reconnects when it returns', async () => {
    const h = harness({ emulator: { pollIntervalMs: 1000, maxReconnectDelayMs: 8000 } });
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('connected');
    expect(h.plugin.nextDelay()).toBe(1000);

    h.mock.offline = true;
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('disconnected');
    expect(h.notifications.some((n) => /lost the connection/i.test(n.text))).toBe(true);
    const first = h.plugin.nextDelay();
    await h.plugin.pollOnce();
    await h.plugin.pollOnce();
    await h.plugin.pollOnce();
    const later = h.plugin.nextDelay();
    expect(later).toBeGreaterThan(first);
    expect(later).toBeLessThanOrEqual(8000);

    h.mock.offline = false;
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('connected');
    expect(h.plugin.nextDelay()).toBe(1000);
  });

  it('turns a hung request into a timeout instead of waiting forever', async () => {
    const h = harness({ emulator: { requestTimeoutMs: 500 } });
    h.mock.hangRequests = 1;
    await h.plugin.pollOnce();
    const snap = h.plugin.getSnapshot();
    expect(snap.connection).toBe('disconnected');
    expect(snap.connectionDetail).toMatch(/did not answer/i);
  });

  it('a failing plugin never throws into Lyla', async () => {
    const h = harness();
    h.mock.offline = true;
    const registry = new ToolRegistry();
    const host = new PluginHost(registry);
    host.add(h.plugin);
    expect(() => host.start()).not.toThrow();
    const result: PluginActionResult = await host.handleAction('emulator-ai', 'pause', {});
    expect(result.ok).toBe(false);
    host.stop();
  });

  it('rebaselines when the event cursor expires', async () => {
    const h = harness();
    await startRun(h);
    h.mock.simulateTurn();
    await h.plugin.pollOnce();
    const before = h.notifications.length;
    h.mock.resetJournal();
    h.mock.events = [];
    // A cursor ahead of the journal expires; the plugin restarts at after=0.
    (h.mock as unknown as { nextEventId: number }).nextEventId = 1;
    h.mock.simulateTurn({ instruction: 'Fresh journal' });
    await h.plugin.pollOnce();
    const events = h.plugin.getSnapshot().events;
    expect(events.map((e) => e.message)).toContain('Fresh journal');
    // The rebaselined snapshot is not announced as new activity.
    expect(h.notifications.length).toBe(before);
  });
});

// ---------- Malformed responses and capabilities ----------

describe('malformed responses and unsupported capabilities', () => {
  it('rejects non-JSON, bad envelopes, and bad payloads', async () => {
    const h = harness();
    await h.plugin.pollOnce();
    const client = h.plugin.client;
    for (const kind of ['not_json', 'bad_envelope', 'bad_data'] as const) {
      h.mock.malformed.set('/status', kind);
      await expect(client.status()).rejects.toMatchObject({ code: 'malformed_response' });
    }
  });

  it('keeps the connection when one poll is malformed', async () => {
    const h = harness();
    await h.plugin.pollOnce();
    h.mock.malformed.set('/status', 'bad_data');
    await h.plugin.pollOnce();
    expect(h.plugin.getSnapshot().connection).toBe('connected');
    expect(h.plugin.getSnapshot().connectionDetail).toMatch(/malformed/);
  });

  it('refuses features Emulator AI does not offer, before sending', async () => {
    const h = harness({ mock: { features: { team_messages: false, step_through: false }, modes: ['agent'] } });
    await startRun(h, 'mario kart');
    const sent = h.mock.requests.length;
    const msg = await runTool(h, 'emulator_ai_send_message', { message: 'Take the inside line' });
    expect(msg.ok).toBe(false);
    expect(msg.error).toMatch(/does not support team messages/);
    const step = await runTool(h, 'emulator_ai_run_control', { action: 'step' });
    expect(step.ok).toBe(false);
    expect(step.error).toMatch(/step through/);
    expect(h.mock.requests.filter((r) => r.method === 'POST')).toHaveLength(
      h.mock.requests.slice(0, sent).filter((r) => r.method === 'POST').length,
    );
  });

  it('refuses team mode when only agent mode exists', async () => {
    const h = harness({ mock: { modes: ['agent'] } });
    await h.plugin.pollOnce();
    const result = await runTool(h, 'emulator_ai_start_run', { game: 'firered', mode: 'team' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/does not offer team mode/);
  });

  it('works without a screenshot archive', async () => {
    const h = harness({ mock: { screenshotBase64: null } });
    await h.plugin.pollOnce();
    const res = await h.plugin.handleAction('getScreenshot', {});
    expect(res.ok).toBe(false);
  });

  it('validates run start bodies against the spec', () => {
    expect(() => validateRunStart({})).toThrow(/profile or a goal/);
    expect(() => validateRunStart({ goal: 'x', max_steps: 0 })).toThrow(/max_steps/);
    expect(() => validateRunStart({ goal: 'x', mode: 'solo' as 'agent' })).toThrow(/agent or team/);
    expect(validateRunStart({ profile_code: ' BPRE ', mode: 'team' })).toEqual({ profile_code: 'BPRE', mode: 'team' });
  });

  it('maps API error envelopes to typed errors', async () => {
    const mock = new MockEmulatorAi();
    const client = new EmulatorAiClient({ baseUrl: 'http://127.0.0.1:8765', token: 'test-token', timeoutMs: 2000, fetch: mock.fetch });
    await expect(client.stopRun()).rejects.toMatchObject({ code: 'no_active_run', status: 409 });
    await expect(client.startRun({ profile_code: 'NOPE' })).rejects.toBeInstanceOf(EmulatorAiError);
  });
});

// ---------- Run controls ----------

describe('run controls', () => {
  let h: Harness;
  beforeEach(async () => {
    h = harness();
  });

  it('starts, pauses, continues, and stops a run with validated requests', async () => {
    await startRun(h, 'firered');
    expect(h.mock.run?.profile_code).toBe('BPRE');
    expect(h.mock.run?.mode).toBe('team');
    const startBody = h.mock.requests.find((r) => r.path === '/run/start')?.body as Record<string, unknown>;
    expect(Object.keys(startBody).sort()).toEqual(['mode', 'profile_code']);

    expect((await runTool(h, 'emulator_ai_run_control', { action: 'pause' })).output).toMatch(/Pause requested/);
    expect(h.mock.run?.state).toBe('paused');
    expect((await runTool(h, 'emulator_ai_run_control', { action: 'continue' })).output).toMatch(/Resumed/);
    expect(h.mock.run?.state).toBe('running');
    expect((await runTool(h, 'emulator_ai_run_control', { action: 'stop' })).output).toMatch(/Stop requested/);
    expect(h.mock.run).toBeNull();
    for (const r of h.mock.requests.filter((x) => x.path.startsWith('/run/') && x.path !== '/run/start')) {
      expect(r.body).toEqual({});
    }
  });

  it('continue releases a step in step-through mode', async () => {
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'firered', step_through: true });
    h.mock.simulateTurn();
    expect(h.mock.run?.state).toBe('waiting_for_step');
    const result = await runTool(h, 'emulator_ai_run_control', { action: 'continue' });
    expect(result.output).toMatch(/Released one step/);
  });

  it('asks which game when several profiles match', async () => {
    await h.plugin.pollOnce();
    const result = await runTool(h, 'emulator_ai_start_run', { game: 'Pokémon' });
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ needsClarification: true });
    expect(result.output).toMatch(/FireRed.*LeafGreen/);
    expect(h.mock.run).toBeNull();
  });

  it('applies the chosen mode to the next run', async () => {
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_set_mode', { mode: 'agent' });
    await runTool(h, 'emulator_ai_start_run', { game: 'leafgreen' });
    expect(h.mock.run?.mode).toBe('agent');
  });

  it('reports a clear error when controlling with no active run', async () => {
    await h.plugin.pollOnce();
    const result = await runTool(h, 'emulator_ai_run_control', { action: 'pause' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/No Emulator AI run is active/);
  });

  it('refuses a second start while a run is active', async () => {
    await startRun(h);
    const result = await runTool(h, 'emulator_ai_start_run', { game: 'leafgreen' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already running/);
  });

  it('reads run history', async () => {
    await startRun(h);
    h.mock.finishRun('completed');
    const result = await runTool(h, 'emulator_ai_history', { limit: 5 });
    expect(result.output).toMatch(/FireRed.*completed/);
  });
});

// ---------- Messages ----------

describe('message delivery', () => {
  it('delivers a plain-language hint as {"message": ...}', async () => {
    const h = harness();
    await startRun(h);
    const result = await runTool(h, 'emulator_ai_send_message', { message: 'Heal before the next battle.' });
    expect(result.ok).toBe(true);
    expect(h.mock.messages).toEqual(['Heal before the next battle.']);
    expect(h.mock.requests.find((r) => r.path === '/message')?.body).toEqual({ message: 'Heal before the next battle.' });
  });

  it('refuses raw controller input', async () => {
    const h = harness();
    await startRun(h);
    for (const raw of ['A A B UP LEFT', 'press A', '{"buttons": ["A"], "hold_ms": 80}', 'up, up, down, down']) {
      const result = await runTool(h, 'emulator_ai_send_message', { message: raw });
      expect(result.ok, raw).toBe(false);
    }
    expect(h.mock.messages).toHaveLength(0);
  });

  it('enforces the 2000 character limit', async () => {
    const h = harness();
    await startRun(h);
    const result = await runTool(h, 'emulator_ai_send_message', { message: 'Explore. '.repeat(300) });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/2000/);
  });
});

// ---------- Screenshots ----------

describe('screenshot processing', () => {
  it('decodes the archived screenshot and reads it with a local vision model', async () => {
    const h = harness();
    await startRun(h);
    const result = await runTool(h, 'emulator_ai_describe_game', {});
    expect(result.output).toMatch(/Professor Oak/);
    const image = h.vision.requests[0].image;
    expect(image.mimeType).toBe('image/png');
    expect(image.bytes.equals(Buffer.from(PNG_1X1_BASE64, 'base64'))).toBe(true);
    expect(image.width).toBe(240);
  });

  it('asks before sending a screenshot to a cloud provider, and falls back to text when declined', async () => {
    const h = harness({ llm: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'k' } });
    await startRun(h);
    h.mock.simulateTurn({ observation: 'Oak is handing over a Pokedex.' });
    await h.plugin.pollOnce();
    const ctx = toolCtx(false);
    const result = await runTool(h, 'emulator_ai_describe_game', {}, ctx);
    expect(ctx.asked[0]).toMatch(/openai/);
    expect(h.vision.requests).toHaveLength(0);
    expect(result.output).toMatch(/Pokedex/);
  });

  it('exposes the screenshot to the UI as base64 with mime type and time', async () => {
    const h = harness();
    await startRun(h);
    const res = await h.plugin.handleAction('getScreenshot', {});
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({ mimeType: 'image/png', base64: PNG_1X1_BASE64, width: 240 });
  });
});

// ---------- Event monitoring ----------

describe('agent event monitoring', () => {
  it('polls incrementally without duplicates and announces important events only', async () => {
    const h = harness();
    await startRun(h);
    for (let i = 0; i < 3; i++) h.mock.simulateTurn({ instruction: `Turn ${i}` });
    await h.plugin.pollOnce();
    await h.plugin.pollOnce();
    const ids = h.plugin.getSnapshot().events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const afters = h.mock.requests.filter((r) => r.path === '/events').length;
    expect(afters).toBeGreaterThanOrEqual(3);
    expect(h.notifications.some((n) => /started a team run/.test(n.text))).toBe(true);
    expect(h.notifications.some((n) => /Turn/.test(n.text))).toBe(false);

    h.mock.finishRun('completed', 'Goal reached');
    await h.plugin.pollOnce();
    const ended = h.notifications.find((n) => /run ended/.test(n.text));
    expect(ended?.importance).toBe('important');
    expect(ended?.speak).toBe(true);
  });

  it('drains has_more pages in one poll', async () => {
    const h = harness();
    await startRun(h);
    for (let i = 0; i < 150; i++) h.mock.simulateTurn({ instruction: `T${i}` });
    await h.plugin.pollOnce();
    const last = h.plugin.getSnapshot().events.at(-1);
    expect(last?.message).toBe('T149');
  });

  it('speaks turn updates only when spoken updates are set to all', async () => {
    const h = harness({ emulator: { spokenUpdates: 'all' } });
    await startRun(h);
    h.mock.simulateTurn({ instruction: 'Walk north' });
    await h.plugin.pollOnce();
    expect(h.notifications.some((n) => /Walk north/.test(n.text) && n.speak)).toBe(true);
  });

  it('summarises what the agents are doing', async () => {
    const h = harness();
    await startRun(h);
    h.mock.simulateTurn({ instruction: 'Talk to Oak' });
    await h.plugin.pollOnce();
    const result = await runTool(h, 'emulator_ai_status', {});
    expect(result.output).toMatch(/running in team mode, step 1/);
    expect(result.output).toMatch(/Talk to Oak/);
  });

  it('explains a loop when asked why the AI is stuck', async () => {
    const h = harness();
    await startRun(h);
    for (let i = 0; i < 5; i++) h.mock.simulateTurn({ buttons: ['A'], instruction: 'Advance the dialog', outcome: 'No change on screen.' });
    h.mock.loopWarning();
    await h.plugin.pollOnce();
    const result = await runTool(h, 'emulator_ai_diagnose', {});
    expect(result.output).toMatch(/same input \(A\)/);
    expect(result.output).toMatch(/possibly stuck/);
  });
});

// ---------- Supervision ----------

async function stuckRun(h: Harness) {
  await startRun(h);
  for (let i = 0; i < 5; i++) {
    h.mock.simulateTurn({ buttons: ['A'], instruction: 'Advance the dialog', outcome: 'No change on screen.' });
  }
  await h.plugin.pollOnce();
}

describe('supervision', () => {
  it('defaults to passive: reports a loop but sends nothing', async () => {
    const h = harness();
    expect(h.plugin.getSnapshot().supervision.mode).toBe('passive');
    await stuckRun(h);
    const outcome = await h.plugin.supervisor.review();
    expect(outcome.action).toBe('reported');
    expect(h.mock.messages).toHaveLength(0);
    expect(h.llm.calls).toHaveLength(0);
    expect(h.notifications.some((n) => /may be stuck/.test(n.text))).toBe(true);
  });

  it('does not report the same finding twice', async () => {
    const h = harness();
    await stuckRun(h);
    await h.plugin.supervisor.review();
    const again = await h.plugin.supervisor.review();
    expect(again.action).toBe('none');
  });

  it('advisory mode queues a hint for approval and sends only when approved', async () => {
    const h = harness({ supervision: { mode: 'advisory' } });
    await stuckRun(h);
    const outcome = await h.plugin.supervisor.review();
    expect(outcome.action).toBe('suggested');
    expect(h.mock.messages).toHaveLength(0);
    const pending = h.plugin.getSnapshot().suggestions;
    expect(pending).toHaveLength(1);
    const approved = await runTool(h, 'emulator_ai_review_suggestion', { decision: 'approve' });
    expect(approved.ok).toBe(true);
    expect(h.mock.messages[0]).toMatch(/START/);
    expect(h.plugin.getSnapshot().suggestions).toHaveLength(0);
  });

  it('autonomous mode sends a hint, then honours cooldown, duplicates, and hourly limits', async () => {
    const h = harness({
      supervision: { mode: 'autonomous', interventionCooldownMs: 60_000, maxInterventionsPerHour: 2, duplicateWindowMs: 600_000 },
    });
    await stuckRun(h);
    const first = await h.plugin.supervisor.review();
    expect(first.action).toBe('sent');
    expect(h.mock.messages).toHaveLength(1);

    // New loop evidence inside the cooldown: held back.
    h.mock.simulateTurn({ buttons: ['A'], outcome: 'No change on screen.' });
    await h.plugin.pollOnce();
    h.clock.now += 10_000;
    const cooled = await h.plugin.supervisor.review();
    expect(cooled.action).toBe('blocked');
    expect(cooled.blockedBy).toMatch(/Cooling down/);

    // After the cooldown the same hint is a duplicate.
    h.mock.simulateTurn({ buttons: ['A'], outcome: 'No change on screen.' });
    await h.plugin.pollOnce();
    h.clock.now += 120_000;
    const dup = await h.plugin.supervisor.review();
    expect(dup.action).toBe('blocked');
    expect(dup.blockedBy).toMatch(/already sent/);
    expect(h.mock.messages).toHaveLength(1);

    // A different hint may go out; then the hourly limit stops a third.
    h.llm.reply = 'Check the bag for a key item.';
    h.mock.simulateTurn({ buttons: ['A'], outcome: 'No change on screen.' });
    await h.plugin.pollOnce();
    expect((await h.plugin.supervisor.review()).action).toBe('sent');
    h.llm.reply = 'Try talking to the nurse.';
    h.mock.simulateTurn({ buttons: ['A'], outcome: 'No change on screen.' });
    await h.plugin.pollOnce();
    h.clock.now += 120_000;
    const limited = await h.plugin.supervisor.review();
    expect(limited.action).toBe('blocked');
    expect(limited.blockedBy).toMatch(/2 hints per hour/);
    expect(h.mock.messages).toHaveLength(2);
  });

  it('caps model requests per hour and falls back to a plain hint', async () => {
    const h = harness({ supervision: { mode: 'advisory', maxModelRequestsPerHour: 0, useVision: false } });
    await stuckRun(h);
    const outcome = await h.plugin.supervisor.review();
    expect(outcome.action).toBe('suggested');
    expect(h.llm.calls).toHaveLength(0);
    expect(outcome.hint).toMatch(/Lyla \(supervisor\)/);
  });

  it('keeps gameplay data away from cloud models unless allowed', async () => {
    const h = harness({ llm: { provider: 'anthropic', model: 'claude-sonnet-4-20250514', apiKey: 'k' }, supervision: { mode: 'advisory' } });
    await stuckRun(h);
    await h.plugin.supervisor.review();
    expect(h.llm.calls).toHaveLength(0);
    expect(h.vision.requests).toHaveLength(0);
    expect(h.plugin.getSnapshot().supervision.note).toMatch(/stays on this machine/);
  });

  it('uses the screenshot when vision is allowed, and never lets a model hint carry button input', async () => {
    const h = harness({ supervision: { mode: 'autonomous' }, llmReply: 'A A A B' });
    await stuckRun(h);
    const outcome = await h.plugin.supervisor.review();
    expect(h.vision.requests).toHaveLength(1);
    expect(h.llm.calls[0].messages.at(-1)?.content).toMatch(/Professor Oak/);
    expect(outcome.hint).not.toBe('A A A B');
    expect(outcome.hint).toMatch(/Lyla \(supervisor\)/);
    expect(h.mock.messages.every((m) => !looksLikeRawControllerInput(m))).toBe(true);
  });

  it('only reports for Agent mode runs, since hints use the Team queue', async () => {
    const h = harness({ supervision: { mode: 'autonomous' } });
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'mario kart' });
    for (let i = 0; i < 5; i++) h.mock.simulateTurn({ buttons: ['A'] });
    await h.plugin.pollOnce();
    const outcome = await h.plugin.supervisor.review();
    expect(outcome.action).toBe('reported');
    expect(h.mock.messages).toHaveLength(0);
  });

  it('asks before switching to autonomous and persists the choice', async () => {
    const h = harness();
    const declined = toolCtx(false);
    const r1 = await runTool(h, 'emulator_ai_set_supervision', { mode: 'autonomous' }, declined);
    expect(r1.ok).toBe(false);
    expect(h.plugin.getSnapshot().supervision.mode).toBe('passive');
    const r2 = await runTool(h, 'emulator_ai_set_supervision', { mode: 'autonomous' }, toolCtx(true));
    expect(r2.ok).toBe(true);
    expect(h.plugin.getSnapshot().supervision.mode).toBe('autonomous');
    expect(h.persisted).toHaveLength(1);
  });
});

// ---------- Natural language ----------

async function routed(text: string, tools: string[]) {
  registerMockIntentRouter(emulatorAiMockRouter);
  const provider = new MockLlmProvider();
  const events: LlmStreamEvent[] = [];
  for await (const e of provider.completeStream({
    messages: [{ role: 'user', content: text }],
    tools: tools.map((name) => ({ name, description: '', parameters: {} })),
  })) {
    events.push(e);
  }
  const call = events.find((e) => e.type === 'tool_call')?.toolCall;
  return call ? { name: call.name, args: JSON.parse(call.arguments) as Record<string, unknown> } : null;
}

describe('natural language tool invocation', () => {
  const h = harness();
  const names = h.plugin.tools().map((t) => t.name);

  it.each([
    ['Start playing Pokémon.', 'emulator_ai_start_run', { game: 'Pokémon' }],
    ['Use team mode.', 'emulator_ai_set_mode', { mode: 'team' }],
    ['Pause the game.', 'emulator_ai_run_control', { action: 'pause' }],
    ['Tell the team to heal before the next battle.', 'emulator_ai_send_message', { message: 'Heal before the next battle.' }],
    ['What are the agents doing?', 'emulator_ai_status', {}],
    ['Why is the AI stuck?', 'emulator_ai_diagnose', {}],
    ['Describe what is happening in the game.', 'emulator_ai_describe_game', {}],
    ['Continue playing.', 'emulator_ai_run_control', { action: 'continue' }],
    ['What progress have you made?', 'emulator_ai_status', {}],
    ['Stop the emulator AI.', 'emulator_ai_run_control', { action: 'stop' }],
    ['Switch to advisory supervision', 'emulator_ai_set_supervision', { mode: 'advisory' }],
    ['Send that hint', 'emulator_ai_review_suggestion', { decision: 'approve' }],
  ])('"%s" → %s', async (text, tool, args) => {
    const call = await routed(text, names);
    expect(call?.name).toBe(tool);
    expect(call?.args).toEqual(args);
  });

  it('leaves ordinary requests alone, and does nothing when the plugin tools are absent', async () => {
    expect(await routed('Open Chrome', names)).toMatchObject({ name: 'open_application' });
    expect(await routed('Pause the game.', [])).toBeNull();
    expect(await routed('Stop', names)).toBeNull();
  });

  it('every tool schema is a plain object the LLM tool format accepts', () => {
    const registry = new ToolRegistry();
    for (const tool of h.plugin.tools()) registry.register(tool);
    for (const spec of registry.toLlmTools()) {
      expect(spec.name).toMatch(/^emulator_ai_/);
      expect(spec.parameters.type).toBe('object');
    }
  });

  it('PluginHost offers the tools only while the plugin is active', () => {
    const on = harness();
    const registry = new ToolRegistry();
    const host = new PluginHost(registry);
    host.add(on.plugin);
    expect(registry.get('emulator_ai_status')).toBeDefined();
    host.remove(on.plugin.id);
    expect(registry.get('emulator_ai_status')).toBeUndefined();
    expect(registry.get('get_system_status')).toBeUndefined();
  });
});

// ---------- Analysis helpers ----------

describe('analysis helpers', () => {
  const profiles = [
    { game_code: 'BPRE', game_title: 'Pokemon FireRed Version', goal: '', mode: 'team' },
    { game_code: 'BPGE', game_title: 'Pokemon LeafGreen Version', goal: '', mode: 'team' },
    { game_code: 'AMKE', game_title: 'Mario Kart Super Circuit', goal: '', mode: 'agent' },
  ];

  it('matches profiles by title, code, and accents', () => {
    expect(matchProfile('fire red', profiles)).toMatchObject({ kind: 'match', profile: { game_code: 'BPRE' } });
    expect(matchProfile('amke', profiles)).toMatchObject({ kind: 'match', profile: { game_code: 'AMKE' } });
    expect(matchProfile('Pokémon', profiles).kind).toBe('ambiguous');
    expect(matchProfile('zelda', profiles).kind).toBe('none');
  });

  it('allows strategy that mentions buttons but blocks pure input', () => {
    expect(looksLikeRawControllerInput('Try START instead of repeating A.')).toBe(false);
    expect(looksLikeRawControllerInput('Heal before the next battle')).toBe(false);
    expect(looksLikeRawControllerInput('A, A, B, START')).toBe(true);
  });

  it('spots near-duplicate hints', () => {
    expect(messageSimilarity('Open the menu with START.', 'open the menu with start')).toBe(1);
    expect(messageSimilarity('Open the menu', 'Talk to the nurse')).toBeLessThan(0.3);
  });

  it('digests turns into objective, recent inputs, and findings', () => {
    const events = Array.from({ length: 4 }, (_, i) => ({
      id: i + 1,
      timestamp: '',
      type: 'team.turn',
      level: 'INFO',
      message: '',
      data: { objective: 'Leave the lab', executed_actions: [{ buttons: ['A'] }], outcome: 'No change' },
    }));
    const digest = digestEvents(events);
    expect(digest.lastObjective).toBe('Leave the lab');
    expect(digest.findings.map((f) => f.kind)).toEqual(['repeated_actions', 'no_progress']);
  });
});

// ---------- End to end through the assistant ----------

describe('assistant integration', () => {
  it('turns "Pause the game." into a validated pause through the chat loop', async () => {
    const { LylaAssistant } = await import('../core/assistant');
    const mock = new MockEmulatorAi();
    const base = structuredClone(DEFAULT_CONFIG);
    const config = mergeConfig({
      ...base,
      plugins: { 'emulator-ai': { enabled: true, settings: { token: 'test-token' } } },
    });
    const source: PluginSource = {
      scan: () => [
        {
          id: 'emulator-ai',
          dir: '',
          removable: false,
          error: null,
          manifest: { id: 'emulator-ai', name: 'Emulator AI', version: '1.0.0', description: '', lylaApi: 1, main: 'main.js' },
        },
      ],
      load: async () => ({
        activate: (ctx) => {
          ctx.registerMockIntentRouter(emulatorAiMockRouter);
          return new EmulatorAiPlugin(ctx, { fetch: mock.fetch, autoTimers: false });
        },
      }),
      resolveFile: () => null,
    };
    const assistant = new LylaAssistant(config, { pluginSource: source });
    await assistant.syncPlugins();
    expect(assistant.listPlugins().find((p) => p.id === 'emulator-ai')).toMatchObject({ installed: true, active: true });
    await assistant.handlePluginAction('emulator-ai', 'refresh', {});
    await assistant.handlePluginAction('emulator-ai', 'start', { profileCode: 'BPRE' });
    expect(mock.run?.state).toBe('running');

    await assistant.chat('Pause the game.');
    expect(mock.run?.state).toBe('paused');
    const messages = assistant.getSnapshot().messages;
    expect(messages.some((m) => m.role === 'tool' && m.toolName === 'emulator_ai_run_control')).toBe(true);
    expect(messages.at(-1)?.content).toMatch(/Pause requested/);
    assistant.stopServices();
  });
});

describe('real HTTP against the mock server', () => {
  it('connects, starts, messages, and reads events over loopback HTTP', async () => {
    const mock = new MockEmulatorAi();
    const server = await mock.listen(0);
    const port = (server.address() as { port: number }).port;
    try {
      const client = new EmulatorAiClient({ baseUrl: `http://127.0.0.1:${port}`, token: 'test-token', timeoutMs: 3000 });
      expect((await client.health()).api_version).toBe('v1');
      await client.discoverCapabilities();
      await client.startRun({ profile_code: 'BPRE', mode: 'team' });
      await client.sendMessage('Heal before the gym.');
      const page = await client.events(0);
      expect(page.events.map((e) => e.type)).toEqual(['run.started', 'message.queued']);
      const empty = await client.events(page.next_cursor);
      expect(empty.events).toHaveLength(0);
      const bad = new EmulatorAiClient({ baseUrl: `http://127.0.0.1:${port}`, token: 'nope', timeoutMs: 3000 });
      await expect(bad.status()).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('supervision pacing', () => {
  it('reports a growing loop once, and again only after it clears', async () => {
    const h = harness();
    await stuckRun(h);
    expect((await h.plugin.supervisor.review()).action).toBe('reported');
    h.mock.simulateTurn({ buttons: ['A'], outcome: 'No change on screen.' });
    await h.plugin.pollOnce();
    expect((await h.plugin.supervisor.review()).action).toBe('none');
    h.mock.simulateTurn({ buttons: ['START'], outcome: 'Menu opened.' });
    await h.plugin.pollOnce();
    expect((await h.plugin.supervisor.review()).action).toBe('none');
    for (let i = 0; i < 4; i++) h.mock.simulateTurn({ buttons: ['B'], outcome: 'Menu opened.' });
    await h.plugin.pollOnce();
    expect((await h.plugin.supervisor.review()).action).toBe('reported');
    expect(h.notifications.filter((n) => /may be stuck/.test(n.text))).toHaveLength(2);
  });

  it('does not review a paused run', async () => {
    const h = harness();
    await stuckRun(h);
    await runTool(h, 'emulator_ai_run_control', { action: 'pause' });
    const outcome = await h.plugin.supervisor.review();
    expect(outcome.reviewed).toBe(false);
    expect(outcome.reason).toMatch(/paused/);
  });
});

describe('suggestion cleanup', () => {
  it('drops pending suggestions when the run ends', async () => {
    const h = harness({ supervision: { mode: 'advisory' } });
    await stuckRun(h);
    await h.plugin.supervisor.review();
    expect(h.plugin.getSnapshot().suggestions).toHaveLength(1);
    h.mock.finishRun();
    await h.plugin.pollOnce();
    await h.plugin.supervisor.review();
    expect(h.plugin.getSnapshot().suggestions).toHaveLength(0);
  });
});

describe('status schema tolerance', () => {
  it('treats null informational fields as not set', async () => {
    const { statusSchema } = await import('../plugins/emulator-ai/src/schemas');
    const parsed = statusSchema.parse({
      run: { active: null, state: null, dry_run: null, step_through: null, run_id: null, last_run: null },
      emulator: { connected: null, running: null, paused: null, has_game: null },
      possible_stuck: false,
    });
    expect(parsed.run).toMatchObject({ active: false, state: 'idle', dry_run: undefined });
    expect(parsed.emulator).toMatchObject({ connected: false });
    expect(() => statusSchema.parse({ run: null })).toThrow();
  });
});

// ---------- Director: LYLA as the player ----------

describe('director mode', () => {
  const DIRECTOR_ON = { ...DEFAULT_SETTINGS.director, enabled: true };
  const decision = (direction: string | null, commentary: string | null) => JSON.stringify({ direction, commentary });

  async function directedRun(h: Harness) {
    await h.plugin.pollOnce();
    const started = await runTool(h, 'emulator_ai_start_run', { game: 'firered' });
    expect(started.ok).toBe(true);
  }

  async function settle(h: Harness) {
    await h.plugin.pollOnce();
    await h.plugin.director.idle();
  }

  it('starts directed runs turn by turn and tells the team who decides', async () => {
    const h = harness({ emulator: { director: DIRECTOR_ON, runNotes: 'Play a Nuzlocke.' } });
    await directedRun(h);
    expect(h.mock.run?.step_through).toBe(true);
    expect(h.mock.run?.state).toBe('waiting_for_step');
    expect(h.mock.lastGameNotes).toMatch(/Run notes:\nPlay a Nuzlocke\./);
    expect(h.mock.lastGameNotes).toMatch(/LYLA is the player for this run/);
  });

  it('leaves game notes alone when there is nothing to add', async () => {
    const h = harness();
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'firered' });
    expect(h.mock.lastGameNotes).toBeNull();
    expect(h.mock.run?.step_through).toBe(false);
  });

  // A made-up game: sheets are user data, supplied through settings.
  const SAMPLE_SHEETS = JSON.stringify([
    {
      title: 'Sample Quest',
      match: ['sample quest'],
      menus: [
        { prompt: 'Choose a character', options: ['Male', 'Female'] },
        { prompt: 'Choose a skin tone', options: ['Light', 'Tan', 'Medium', 'Deep'] },
        {
          prompt: 'Choose a hair color',
          options: ['Brown', 'Blonde', 'Black', 'Red', 'Pink', 'Teal', 'Silver', 'Green', 'Violet', 'Snow Blue', 'Grey', 'White', 'Navy', 'Orange', 'Gold', 'Plum', 'Dark Orange'],
        },
        { prompt: 'Choose a jacket color', options: ['Red', 'Black', 'Navy', 'Teal', 'Grey', 'Green', 'Yellow', 'Orange', 'Purple', 'Pink'] },
        {
          prompt: 'Choose a trim color',
          options: ['Gold', 'Silver', 'Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Brown', 'Black', 'White', 'Blue', 'Light Blue', 'Grey', 'Pink', 'Purple', 'Plum', 'Magenta'],
        },
      ],
    },
  ]);

  it('reads character sheets from settings JSON and reports problems', () => {
    expect(parseGameSheets('')).toEqual({ sheets: [], error: null });
    expect(parseGameSheets('{nope').error).toMatch(/Not valid JSON/);
    const partial = parseGameSheets(JSON.stringify([{ title: 'No menus' }, JSON.parse(SAMPLE_SHEETS)[0]]));
    expect(partial.sheets.map((s) => s.title)).toEqual(['Sample Quest']);
    expect(partial.error).toMatch(/sheet 1 needs a "title"/);
    const sheet = findGameSheet(partial.sheets, null, 'SAMPLE QUEST (v2)')!;
    expect(sheet.title).toBe('Sample Quest');
    expect(findMenu(sheet, "On screen: Choose a hair colour.")?.prompt).toBe('Choose a hair color');
    expect(findMenu(sheet, "moved from 'Choose a skin tone' to 'Choose a jacket colour'")?.prompt).toBe('Choose a jacket color');
    expect(findGameSheet(partial.sheets, 'Some other game')).toBeNull();
  });

  it('gives the team the character sheet from settings, in on-screen order', () => {
    const h = harness({ emulator: { gameSheets: SAMPLE_SHEETS } });
    const notes = h.plugin.composeGameNotes(
      { game_code: 'BPRE', game_title: 'Sample Quest', goal: '', mode: 'team' } as never,
      false,
    );
    expect(notes).toMatch(/Sample Quest character creation/);
    expect(notes).toMatch(/"Choose a hair color" — 17 options/);
    expect(notes).toMatch(/1\. Brown \(no RIGHT presses: it is already showing, just press A\)/);
    expect(notes).toMatch(/17\. Dark Orange \(16 RIGHT presses\)/);
    expect(notes).toMatch(/10\. Pink \(9 RIGHT presses\)/); // jacket
    expect(notes).toMatch(/opens showing its first option, and each RIGHT press moves to the next option/);
    expect(notes).toMatch(/17\. Magenta/); // trim
    // Other games get nothing extra.
    expect(
      h.plugin.composeGameNotes({ game_code: 'BPRE', game_title: 'Pokemon FireRed Version', goal: '', mode: 'team' } as never, false),
    ).toBeUndefined();
  });

  const SAMPLE = { profiles: [{ game_code: 'SMPL', game_title: 'Sample Quest', goal: 'Get the first badge', mode: 'team' }] };
  const SAMPLE_MENUS = [
    ['Choose a character: Male or Female.', 'Choose a character'],
    ['The game asks: choose a skin tone.', 'Choose a skin tone'],
    ['Hair color menu is open.', 'Choose a hair color'],
    ['Now choosing a jacket color.', 'Choose a jacket color'],
    ['Trim color menu.', 'Choose a trim color'],
  ];

  it('plans the whole look at the start, then reminds the team at each menu without model calls', async () => {
    const h = harness({
      emulator: { director: DIRECTOR_ON, checkInSeconds: 3600, gameSheets: SAMPLE_SHEETS },
      mock: SAMPLE,
      llmReply: JSON.stringify({
        direction: 'Name me NOVA.',
        commentary: 'Pink jacket, obviously.',
        // Full prompts and short keys both work.
        picks: { character: 'female', 'skin tone': 'Tan', 'Choose a hair color': 'snow blue', jacket: 'Pink', 'trim color': 'Gold' },
      }),
    } as never);
    await h.plugin.pollOnce();
    expect(await runTool(h, 'emulator_ai_start_run', { game: 'sample quest' })).toMatchObject({ ok: true });
    expect(h.mock.lastGameNotes).toMatch(/Sample Quest character creation/);
    expect(h.mock.lastGameNotes).toMatch(/never press RIGHT and A in the same turn/);
    await settle(h);
    expect(h.llm.calls[0].messages[0].content).toMatch(/Pick your whole look now/);
    const plan = h.mock.messages.at(-1)!;
    expect(plan).toMatch(/^LYLA \(the player\) decides: Name me NOVA\. My character creation picks:/);
    expect(plan).toContain('"Choose a character": Female (option 2 of 2, 1 RIGHT press on this screen)');
    expect(plan).toContain('"Choose a hair color": Snow Blue (option 10 of 17, 9 RIGHT presses on this screen)');
    expect(plan).toContain('"Choose a jacket color": Pink (option 10 of 10, 9 RIGHT presses on this screen)');
    expect(plan).toContain('"Choose a trim color": Gold (option 1 of 17, no RIGHT presses: it is already showing, just press A)');

    for (const [observation, prompt] of SAMPLE_MENUS) {
      h.mock.simulateTurn({ observation, outcome: 'Menu opened.' });
      await settle(h);
      expect(h.llm.calls).toHaveLength(1); // reminders cost no model calls
      expect(h.mock.messages.at(-1)).toContain(`Now on "${prompt}"`);
      expect(h.plugin.getSnapshot().director.phase).toBe('character_creation');
    }
    // The reminder on hair also names the jacket coming next.
    expect(h.mock.messages.some((m) => /Now on "Choose a hair color".*Next, "Choose a jacket color": Pink \(option 10 of 10/.test(m))).toBe(true);
    const sent = h.mock.messages.length;
    h.mock.simulateTurn({ observation: 'Trim color menu. Cursor moved.', outcome: 'Cursor moved.' });
    await settle(h);
    expect(h.mock.messages).toHaveLength(sent); // same menu: nothing new

    // Creation over after a few turns with no menu: back to key moments.
    for (let i = 0; i < 3; i++) {
      expect(h.plugin.getSnapshot().director.phase).toBe('character_creation');
      h.mock.simulateTurn({ observation: 'Professor talks about the region.', outcome: 'Dialog advanced.' });
      await settle(h);
    }
    expect(h.plugin.getSnapshot().director.phase).toBeNull();
    h.llm.reply = decision('Explore the tall grass.', null);
    h.mock.simulateTurn({ observation: 'Walked outside.', outcome: 'Entered Route 1.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(2);
    expect(h.llm.calls[1].messages[1].content).toMatch(/new place/);
  });

  it('ignores the plan echoed in the intro and keeps character creation on until the menus are done', async () => {
    const h = harness({
      emulator: { director: DIRECTOR_ON, checkInSeconds: 3600, gameSheets: SAMPLE_SHEETS },
      mock: SAMPLE,
      llmReply: JSON.stringify({ direction: null, commentary: null, picks: { character: 'Female', jacket: 'Pink' } }),
    } as never);
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'sample quest' });
    await settle(h);
    // Like the real run: the team's plan repeats her pick while the intro is still on screen.
    for (let i = 0; i < 10; i++) {
      h.mock.simulateTurn({
        observation: 'Introductory narrative text.',
        objective: 'Navigate to the Female character option (option 2) on the Choose a character screen.',
        outcome: 'Dialog advanced.',
      });
      await settle(h);
      expect(h.plugin.getSnapshot().director.phase).toBeNull();
    }
    h.mock.simulateTurn({ observation: 'The character selection screen shows Male and Female.', visibleText: ['Choose a character.'], outcome: 'Menu opened.' });
    await settle(h);
    expect(h.plugin.getSnapshot().director.phase).toBe('character_creation');
    expect(h.mock.messages.at(-1)).toContain('Now on "Choose a character": Female');
    // Several turns on the menus without naming one: still in character creation.
    for (let i = 0; i < 6; i++) {
      h.mock.simulateTurn({ observation: 'A highlighted option changed.', outcome: 'Cursor moved.' });
      await settle(h);
    }
    expect(h.plugin.getSnapshot().director.phase).toBe('character_creation');
  });

  it('follows character creation from what the real Emulator AI reports', async () => {
    const h = harness({
      emulator: { director: DIRECTOR_ON, checkInSeconds: 3600, gameSheets: SAMPLE_SHEETS },
      mock: SAMPLE,
      llmReply: JSON.stringify({
        direction: null,
        commentary: null,
        picks: { gender: 'Female', skin: 'Deep', hair: 'Pink', jacket: 'Black', trim: 'Magenta' },
      }),
    } as never);
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'sample quest' });
    await settle(h);
    expect(h.mock.messages.at(-1)).toContain('"Choose a character": Female');
    expect(h.mock.messages.at(-1)).toContain('"Choose a trim color": Magenta (option 17 of 17, 16 RIGHT presses');

    // The observer's scene never names the menu; the title is only in visible_text,
    // and the evaluation describes the page the turn moved on to.
    const pages = [
      { visibleText: ['Choose a character.'], outcome: "The screen moved from 'Choose a character' to 'Choose a skin tone'.", now: 'Choose a skin tone' },
      { visibleText: ['Choose a skin tone.'], outcome: "The screen has transitioned from 'Choose a skin tone' to 'Choose a hair colour'.", now: 'Choose a hair color' },
      { visibleText: ['Choose a hair colour.'], outcome: "The text box now reads 'Choose a jacket colour.'", now: 'Choose a jacket color' },
      { visibleText: ['Choose a jacket colour.'], outcome: "Moved on to the 'Choose a trim colour' prompt.", now: 'Choose a trim color' },
    ];
    for (const page of pages) {
      h.mock.simulateTurn({
        observation: 'A character customization menu with a large sprite and green arrows.',
        visibleText: page.visibleText,
        outcome: page.outcome,
      });
      await settle(h);
      expect(h.mock.messages.at(-1)).toContain(`Now on "${page.now}"`);
      expect(h.plugin.getSnapshot().director.phase).toBe('character_creation');
    }
    expect(h.llm.calls).toHaveLength(1);
  });

  it('decides a creation menu on the spot when the start plan left it out', async () => {
    const h = harness({
      emulator: { director: DIRECTOR_ON, checkInSeconds: 3600, gameSheets: SAMPLE_SHEETS },
      mock: SAMPLE,
      llmReply: JSON.stringify({ direction: null, commentary: null, picks: { character: 'Male', jacket: 'Purple', trim: 'Not a colour' } }),
    } as never);
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'sample quest' });
    await settle(h);
    h.llm.reply = decision('Choose a trim color: Light Blue', 'Cool trim.');
    h.mock.simulateTurn({ observation: 'Trim color menu.', outcome: 'Menu opened.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(2);
    expect(h.llm.calls[1].messages[0].content).toContain('On screen now: "Choose a trim color"');
    expect(h.mock.messages.at(-1)).toContain('Now on "Choose a trim color": Light Blue (option 12 of 17, 11 RIGHT presses on this screen)');
  });

  it('decides in character at the start, using her personality, then releases the turn', async () => {
    const h = harness({
      emulator: { director: DIRECTOR_ON },
      llmReply: decision('I am a girl named NOVA, and I want the fire starter.', 'Fire. Obviously.'),
    });
    h.ctx.getPersona = () => ({
      name: 'LYLA',
      nickname: '',
      humor: 80,
      sarcasm: 70,
      verbosity: 20,
      formality: 10,
      proactivity: 90,
      playful: true,
      notes: 'Loves fire types and reckless plans.',
      description: 'LYLA is bold and cheeky. In the user\'s words: Loves fire types and reckless plans.',
    });
    await directedRun(h);
    await settle(h);
    expect(h.llm.calls).toHaveLength(1);
    expect(h.llm.calls[0].messages[0].content).toMatch(/Loves fire types and reckless plans/);
    expect(h.llm.calls[0].messages[1].content).toMatch(/starting/);
    expect(h.mock.messages).toEqual(['LYLA (the player) decides: I am a girl named NOVA, and I want the fire starter.']);
    expect(h.notifications.map((n) => n.text)).toContain('Fire. Obviously.');
    expect(h.notifications.find((n) => n.text === 'Fire. Obviously.')?.speak).toBe(true);
    expect(h.mock.run?.state).toBe('running');
    expect(h.plugin.getSnapshot().director).toMatchObject({
      enabled: true,
      directing: true,
      lastDecision: { direction: 'I am a girl named NOVA, and I want the fire starter.' },
    });
  });

  it('lets ordinary turns through without a model call, and steps in when a choice appears', async () => {
    const h = harness({ emulator: { director: DIRECTOR_ON }, llmReply: decision(null, null) });
    await directedRun(h);
    await settle(h); // start moment
    expect(h.llm.calls).toHaveLength(1);

    h.mock.simulateTurn({ observation: 'Professor Oak keeps talking.', outcome: 'Dialog advanced.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(1);
    expect(h.mock.run?.state).toBe('running');

    h.llm.reply = decision('Name me NOVA: N, O, V, A.', 'NOVA. It has a ring to it.');
    h.mock.simulateTurn({ observation: 'The naming screen asks: Your name?', outcome: 'Name entry opened.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(2);
    expect(h.llm.calls[1].messages[1].content).toMatch(/a choice is on screen/);
    expect(h.mock.messages.at(-1)).toMatch(/Name me NOVA/);
    expect(h.mock.run?.state).toBe('running');

    // Still on the naming screen next turn: no second decision for the same choice.
    h.mock.simulateTurn({ observation: 'Still on the naming screen; N is entered.', outcome: 'Letter entered.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(2);

    h.llm.reply = decision('Explore the tall grass.', null);
    h.mock.simulateTurn({ observation: 'Walked north.', outcome: 'Entered Route 1.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(3);
    expect(h.llm.calls[2].messages[1].content).toMatch(/new place/);
  });

  it('decides each of several back-to-back choices', async () => {
    const h = harness({ emulator: { director: DIRECTOR_ON }, llmReply: decision(null, null) });
    await directedRun(h);
    await settle(h); // start moment
    const screens = [
      { observation: 'Oak asks: are you a boy or a girl?', kind: 'gender' },
      { observation: 'The naming screen asks: Your name?', kind: 'name' },
      { observation: "Oak asks for your rival's name.", kind: 'rival name' },
      { observation: 'Three Poke Balls on the table: pick your starter.', kind: 'starter' },
    ];
    for (const [i, screen] of screens.entries()) {
      h.mock.simulateTurn({ observation: screen.observation, outcome: 'Dialog advanced.' });
      await settle(h);
      expect(h.llm.calls).toHaveLength(i + 2);
      expect(h.llm.calls[i + 1].messages[1].content).toContain(`a choice is on screen (${screen.kind})`);
    }
  });

  it('checks in after a quiet stretch', async () => {
    const h = harness({ emulator: { director: { ...DIRECTOR_ON, checkInSeconds: 60 } }, llmReply: decision(null, null) });
    await directedRun(h);
    await settle(h);
    h.clock.now += 61_000;
    h.mock.simulateTurn({ observation: 'Walking along.', outcome: 'Moved.' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(2);
    expect(h.llm.calls[1].messages[1].content).toMatch(/check-in/);
  });

  it('never passes on button sequences', async () => {
    const h = harness({ emulator: { director: DIRECTOR_ON }, llmReply: decision('A, A, UP, B, START', 'Watch this.') });
    await directedRun(h);
    await settle(h);
    expect(h.mock.messages).toEqual([]);
    expect(h.notifications.map((n) => n.text)).toContain('Watch this.');
    expect(h.mock.run?.state).toBe('running');
  });

  it('keeps gameplay away from cloud models unless allowed, but keeps the run moving', async () => {
    const h = harness({ llm: { provider: 'openai', model: 'gpt-4o' }, emulator: { director: DIRECTOR_ON } });
    await directedRun(h);
    await settle(h);
    expect(h.llm.calls).toHaveLength(0);
    expect(h.mock.run?.state).toBe('running');
    expect(h.notifications.some((n) => /can't make the calls/.test(n.text))).toBe(true);
  });

  it('respects the hourly decision budget', async () => {
    const h = harness({ emulator: { director: { ...DIRECTOR_ON, maxDecisionsPerHour: 1 } }, llmReply: decision(null, null) });
    await directedRun(h);
    await settle(h);
    h.mock.simulateTurn({ observation: 'Are you a boy or a girl?' });
    await settle(h);
    expect(h.llm.calls).toHaveLength(1);
    expect(h.plugin.getSnapshot().director.note).toMatch(/budget/);
    expect(h.mock.run?.state).toBe('running');
  });

  it('does nothing to runs it does not direct', async () => {
    const h = harness({ llmReply: decision('x', 'y') });
    await h.plugin.pollOnce();
    await runTool(h, 'emulator_ai_start_run', { game: 'firered', step_through: true });
    await settle(h);
    expect(h.llm.calls).toHaveLength(0);
    expect(h.mock.run?.state).toBe('waiting_for_step');
  });

  it('turning it on asks first and is saved', async () => {
    const h = harness();
    const declined = await runTool(h, 'emulator_ai_set_director', { enabled: true }, toolCtx(false));
    expect(declined.ok).toBe(false);
    const accepted = await runTool(h, 'emulator_ai_set_director', { enabled: true }, toolCtx(true));
    expect(accepted.ok).toBe(true);
    expect(h.persisted.at(-1)).toMatchObject({ director: { enabled: true } });
    const off = await runTool(h, 'emulator_ai_set_director', { enabled: false }, toolCtx(false));
    expect(off.ok).toBe(true);
  });

  it('reads model replies safely', () => {
    expect(parseDecision('```json\n{"direction": "Pick Charmander.", "commentary": null}\n```')).toEqual({
      direction: 'Pick Charmander.',
      commentary: null,
    });
    expect(parseDecision('I think we should go left!')).toEqual({ direction: null, commentary: 'I think we should go left!' });
    expect(parseDecision('{"direction": "none", "commentary": "null"}')).toEqual({ direction: null, commentary: null });
  });

  it('routes "you play" phrases to director mode, but not "let me play"', async () => {
    const names = harness().plugin.tools().map((t) => t.name);
    expect(await routed('You play the game, I will watch.', names)).toMatchObject({
      name: 'emulator_ai_set_director',
      args: { enabled: true },
    });
    expect(await routed('Stop directing', names)).toMatchObject({ name: 'emulator_ai_set_director', args: { enabled: false } });
    expect((await routed('let me play', names))?.name).not.toBe('emulator_ai_set_director');
  });
});

describe('personality description', () => {
  it('includes the user\'s own notes', async () => {
    const { describePersonality } = await import('../core/personality');
    const text = describePersonality({ ...DEFAULT_CONFIG.personality, notes: 'Hates losing. Names everything after snacks.' });
    expect(text).toMatch(/Names everything after snacks/);
    expect(text).toMatch(/^LYLA is /);
  });
});

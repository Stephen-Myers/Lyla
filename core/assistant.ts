import { EventEmitter } from 'eventemitter3';
import { nanoid } from 'nanoid';
import type {
  AssistantSnapshot,
  AssistantState,
  BrainRequest,
  BrainSnapshot,
  ChatMessage,
  MemoryConfig,
  MemoryEpisode,
  MemoryFact,
  LylaConfig,
  SpeakPayload,
  TurnFrom,
  StreamChunk,
  SystemTelemetry,
  ToolActivity,
  UiMode,
} from '../shared/types';
import { createLlmProvider, type LLMProvider, type LlmMessage } from '../ai/llm/provider';
import { createVisionProvider, type VisionProvider } from '../vision/understand/provider';
import { formatVisualContextForPrompt } from '../vision/context';
import {
  createVoiceProvider,
  type VoiceProvider,
} from '../ai/speech/providers';
import { SentenceSplitter, splitForSpeech } from '../ai/speech/sentences';
import { stripVoiceTags, supportsVoiceTags, VOICE_TAG_GUIDE } from '../shared/voiceTags';
import { checkClip, createSpeechToTextProvider, pcmToWav, type SpeechToTextProvider } from '../ai/speech/stt';
import { buildSystemPrompt, describePersonality, detectSeriousIntent } from './personality';
import { MemoryStore, formatFacts } from './memory';
import { MemoryLearner } from './consolidation';
import { OllamaEmbedder } from './embeddings';
import { estimateTokens } from './memoryText';
import { PermissionGuard } from './permissions';
import { ToolRegistry } from '../tools/types';
import { collectTelemetry, registerBuiltinTools } from '../tools/builtin';
import { registerVisionTools } from '../tools/vision';
import { registerBrowserTabTool } from '../tools/browserTabs';
import { registerAppWindowTool } from '../tools/appWindows';
import { registerBrowserPageTool } from '../tools/browserPage';
import type { WindowInspector } from '../vision/window/inspector';
import { logger } from './logging';
import { PrivacyManager } from '../vision/privacy';
import { ScreenManager } from '../vision/ScreenManager';
import { UnavailableCaptureProvider } from '../vision/capture/provider';
import { registerMockIntentRouter } from '../ai/llm/provider';
import type { PluginContext, PluginNotification } from '../plugin-sdk';
import { PLUGIN_API_VERSION } from '../plugin-sdk/manifest';
import { PluginHost } from './plugins/host';
import { PluginManager } from './plugins/manager';
import type { PluginSource } from './plugins/store';
import type { PluginConfigEntry, PluginInfo } from '../shared/types';
import { ProactiveEngine } from './proactive';
import { decideLocally } from './proactiveModel';
import { mediaContext, type ActivitySample, type NowPlaying } from './proactiveRules';
import { completeText } from './consolidation';
import { localDay, meteredLlm, meteredVision, summarizeUsage, type UsageDelta, type UsagePurpose, type UsageSummary } from './usage';

/**
 * Tokens of recent conversation sent verbatim each step. Older messages are
 * covered by the session's running summary instead.
 */
export const HISTORY_TOKENS = 6000;
/** Earlier tool results shrink to this many characters; only the latest turn's stay whole. */
/** Rounds of tool calls in one answer; the last round must answer with words. */
const MAX_TOOL_STEPS = 6;
const LAST_STEP_NOTE =
  'This is your last step for this answer: no more tools. Answer now from what you found, and say plainly what you could not find.';
const OUT_OF_STEPS = "I ran out of research steps before I could finish. Ask me again and I'll pick up from what I found.";
const OLD_TOOL_RESULT_CHARS = 240;
/** Fold dropped messages into the running summary once this many pile up. */
const SUMMARY_BATCH = 6;
/** Tokens of remembered facts in each prompt. */
const MEMORY_TOKENS = 500;
/** How often memory is tidied (learning from finished sessions, fading). */
const LEARN_INTERVAL_MS = 6 * 60 * 60_000;
/** A restart within the same session shows this many earlier messages again. */
const RESTORE_MESSAGES = 40;

/**
 * A screen reading older than this is left out of the system prompt, so LYLA
 * does not describe a screen that has since changed. The reading itself stays
 * in the conversation as the capture tool's result.
 */
export const VISUAL_CONTEXT_MAX_AGE_MS = 2 * 60_000;

/** Runs on this PC (Ollama, a localhost server, or the offline mock), so costs nothing. */
function isLocalLlm(llm: LylaConfig['llm']): boolean {
  return llm.provider === 'ollama' || llm.provider === 'mock' || /\/\/(localhost|127\.|\[::1\])/.test(llm.baseUrl ?? '');
}

/** States in which she is doing something, so she shouldn't speak up. */
const ACTIVE_STATES = new Set<AssistantState>(['listening', 'thinking', 'speaking', 'working']);

/**
 * Snapshots carry the whole conversation to the window, so they go out at
 * most this often. Streaming a reply used to send one per token.
 */
export const SNAPSHOT_INTERVAL_MS = 80;

/** Chat messages kept in memory. Older ones fall off the top of the chat. */
export const MAX_MESSAGES_IN_MEMORY = 300;

/** How often system telemetry refreshes while the window is visible. */
const TELEMETRY_INTERVAL_MS = 5000;

export interface AssistantEvents {
  stream: (chunk: StreamChunk) => void;
  state: (state: AssistantState) => void;
  snapshot: (snapshot: AssistantSnapshot) => void;
  /** CPU, memory, and battery, sent on their own so they do not resend the chat. */
  telemetry: (telemetry: SystemTelemetry) => void;
  confirm: (payload: { id: string; message: string; from: TurnFrom }) => void;
  /** A confirmation is over: answered, timed out, or dropped by Stop or a new message. */
  confirmClosed: (id: string) => void;
  speak: (payload: SpeakPayload) => void;
  stopSpeak: () => void;
  /** Something went wrong in a turn from the watch, in words for the user. */
  watchNote: (text: string) => void;
  /** The turn from the watch is over: nothing more is written, made or played. Once per turn. */
  watchDone: () => void;
  pluginSnapshot: (payload: { id: string; snapshot: unknown }) => void;
  /** Plugin state or settings changed outside the Settings dialog; persist this config. */
  configChanged: (config: LylaConfig) => void;
  /** Installed/enabled/active plugins changed. */
  pluginsChanged: (plugins: PluginInfo[]) => void;
  /** What the Brain panel shows changed. */
  brain: (snapshot: BrainSnapshot) => void;
}

export interface AssistantOptions {
  screenManager?: ScreenManager;
  /** Memory database. Without one, memory goes under the working folder (tests and scripts). */
  memoryPath?: string;
  /** Old JSON memory files to import once. */
  legacyMemoryFiles?: string[];
  /** Where installed plugins are found and loaded. Without one, no plugins run. */
  pluginSource?: PluginSource;
  /** URL the renderer imports a plugin's renderer.js from. */
  pluginRendererUrl?: (id: string, file: string, version: string) => string | null;
  /** The window helper; with one, she can switch browser tabs and minimize or close apps. */
  windowInspector?: WindowInspector;
}

export class LylaAssistant extends EventEmitter<AssistantEvents> {
  private config: LylaConfig;
  private llm: LLMProvider;
  private voice: VoiceProvider;
  private stt: SpeechToTextProvider | null;
  /** A clip being transcribed. A new press of the talk key drops it. */
  private hearing: AbortController | null = null;
  private memory: MemoryStore;
  private permissions: PermissionGuard;
  private tools = new ToolRegistry();
  private messages: ChatMessage[] = [];
  private activities: ToolActivity[] = [];
  private state: AssistantState = 'idle';
  private telemetry: SystemTelemetry | null = null;
  private abort: AbortController | null = null;
  /** What was playing at the last activity sample. */
  private playing: NowPlaying[] = [];
  private pendingConfirms = new Map<string, { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>();
  private telemetryTimer: NodeJS.Timeout | null = null;
  private telemetryActive = true;
  private silenced = false;
  /** Sentences waiting for text-to-speech, made one at a time ahead of playback. */
  private ttsQueue: string[] = [];
  private ttsBusy = false;
  private ttsAbort = new AbortController();
  /** The renderer still has clips to play. */
  private audioPlaying = false;
  /** Text-to-speech failed during this reply: say so once, then stay quiet until the next one. */
  private ttsFailed = false;
  /** Set while the current turn came from the watch, whose voice then plays there. `here`: still connected. */
  private watch: { voice: boolean; here: boolean } | null = null;
  /** Until then the user is talking to the watch, so what the PC's microphone hears isn't for her. */
  private watchHeardUntil = 0;
  /** Notes held until the reply finishes, so none lands between a tool call and its result. */
  private pendingNotices: string[] = [];
  /** Cuts the reply being written into sentences for speech. */
  private splitter: SentenceSplitter | null = null;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSnapshotAt = 0;
  private screens: ScreenManager;
  private plugins: PluginHost;
  private pluginManager: PluginManager;
  private pluginSnapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingAnnouncements: PluginNotification[] = [];
  private learner: MemoryLearner;
  private learnTimer: ReturnType<typeof setInterval> | null = null;
  private learnSoonTimer: ReturnType<typeof setTimeout> | null = null;
  /** Facts used for the latest reply (the Brain panel's "in use now"). */
  private usedFacts: MemoryFact[] = [];
  /** Oldest message that fit in the context window on the last request. */
  private windowStart = 0;
  /** Speaking up on her own. */
  private proactive: ProactiveEngine;

  constructor(config: LylaConfig, options: AssistantOptions = {}) {
    super();
    this.config = config;
    this.llm = this.metered(createLlmProvider(config.llm), 'chat');
    this.voice = createVoiceProvider(config.voice);
    this.stt = createSpeechToTextProvider(config.voice, config.llm);
    this.memory = new MemoryStore(options.memoryPath, { legacyJson: options.legacyMemoryFiles });
    this.memory.setEmbedder(createEmbedder(config.memory));
    this.learner = new MemoryLearner(
      this.memory,
      () => this.config.memory,
      () => this.backgroundLlm(),
      () => this.emitBrain(),
    );
    this.permissions = new PermissionGuard(config.permissions);
    this.screens =
      options.screenManager ??
      new ScreenManager({
        capture: new UnavailableCaptureProvider(),
        privacy: new PrivacyManager(config.vision),
        config: config.vision,
      });
    registerBuiltinTools(this.tools, this.memory);
    registerVisionTools(this.tools, this.screens);
    if (options.windowInspector) {
      registerBrowserTabTool(this.tools, options.windowInspector);
      registerAppWindowTool(this.tools, options.windowInspector);
      registerBrowserPageTool(this.tools, options.windowInspector);
    }
    this.screens.setVision(this.meteredVision(createVisionProvider(config.llm, config.vision)));
    this.screens.on('VisualContextUpdated', () => this.emitSnapshot());
    this.screens.on('ScreenChanged', () => this.emitSnapshot());
    this.screens.on('WindowChanged', () => this.emitSnapshot());
    this.screens.on('VisionAnalysisStarted', () => this.emitSnapshot());
    this.screens.on('VisionAnalysisCompleted', () => this.emitSnapshot());
    this.plugins = new PluginHost(this.tools);
    this.pluginManager = new PluginManager({
      host: this.plugins,
      source: options.pluginSource ?? null,
      getEntries: () => this.config.plugins,
      setEntry: (id, entry) => this.setPluginEntry(id, entry),
      makeContext: (id) => this.createPluginContext(id),
      rendererUrl: (id, file, version) => options.pluginRendererUrl?.(id, file, version) ?? null,
      changed: () => this.emit('pluginsChanged', this.pluginManager.list()),
    });
    this.proactive = new ProactiveEngine({
      settings: () => ({
        // The offline mock brain can't write a remark.
        proactivity:
          this.config.llm.provider === 'mock' || this.overSpendLimit() ? 0 : this.config.personality.proactivity,
        localModel: this.config.companion.localModel,
        ollamaUrl: this.config.memory.ollamaUrl,
        userName: this.config.user.preferredName || this.config.user.name,
      }),
      // Error and mood states linger until the next reply; only real work counts as busy.
      busy: () => !!this.abort || ACTIVE_STATES.has(this.state) || this.pendingConfirms.size > 0 || this.audioPlaying || this.watchHasTheFloor(),
      glance: () => this.screens.glance(),
      decide: decideLocally,
      write: (about, signal) =>
        completeText(
          this.metered(this.llm, 'remarks'),
          [
            {
              role: 'system',
              content: [
                buildSystemPrompt(this.config.personality, this.config.user, detectSeriousIntent('')),
                this.voiceTagGuide(false),
                this.coreMemoryText(),
              ]
                .filter(Boolean)
                .join('\n'),
            },
            {
              role: 'user',
              content: `You noticed: ${about}\nSay it to the user in one or two short sentences, in your own voice, unprompted. Don't mention screenshots, models, or that you decided to speak.`,
            },
          ],
          signal,
        ).then((text) => text.trim()),
      deliver: (text) => this.postRemark(text),
      facts: (query) => this.memory.search(query, 5).map((f) => f.content),
      excluded: (app, title) => this.screens.isExcluded(app, title),
      musingSources: () => ({
        threads: this.memory.episodes(5).flatMap((e) => e.openThreads),
        facts: this.memory
          .list('active', 50)
          .filter((f) => !f.sensitive)
          .map((f) => f.content),
      }),
      loadState: (key) => this.memory.getMeta(key),
      saveState: (key, value) => this.memory.setMeta(key, value),
    });
    logger.configure(config.logging);
  }

  /** One activity sample from the companion's poll: what's in front, how long since input, quiet or not. */
  observeActivity(sample: ActivitySample & { quiet: boolean }): void {
    this.playing = sample.media ?? [];
    this.proactive.observe(sample);
  }

  /** A remark she makes on her own: shown, saved to the conversation, and spoken when nothing else is. */
  postRemark(text: string): void {
    const message: ChatMessage = {
      id: nanoid(),
      role: 'assistant',
      content: text,
      timestamp: Date.now(),
      status: 'complete',
    };
    this.messages.push(message);
    // Opening a new session here would hide the ended one from chat(), which starts learning from it.
    if (this.memory.session(message.timestamp).ended) this.learnInBackground();
    this.persist(message);
    this.emitSnapshot();
    if (!this.abort && this.state === 'idle' && !this.watchHasTheFloor()) this.enqueueSpeech(splitForSpeech(text));
  }

  private setPluginEntry(id: string, entry: PluginConfigEntry): void {
    this.config = { ...this.config, plugins: { ...this.config.plugins, [id]: entry } };
    this.emit('configChanged', this.config);
  }

  private createPluginContext(id: string): PluginContext {
    const log = (level: 'debug' | 'info' | 'warn' | 'error') => (message: string, data?: unknown) =>
      logger[level](`plugin:${id}`, message, data);
    return {
      pluginId: id,
      apiVersion: PLUGIN_API_VERSION,
      logger: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
      getSettings: () => structuredClone(this.config.plugins[id]?.settings ?? {}),
      saveSettings: (settings) => {
        const current = this.config.plugins[id] ?? { enabled: true, settings: {} };
        const next = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
        this.setPluginEntry(id, { ...current, settings: structuredClone(next) as Record<string, unknown> });
      },
      getPersona: () => {
        const p = this.config.personality;
        return {
          name: 'LYLA',
          nickname: p.nickname ?? '',
          humor: p.humor,
          sarcasm: p.sarcasm,
          verbosity: p.verbosity,
          formality: p.formality,
          proactivity: p.proactivity,
          playful: p.lylaMode,
          notes: p.notes ?? '',
          description: describePersonality(p),
        };
      },
      getLlmConfig: () => this.config.llm,
      getVisionConfig: () => this.config.vision,
      createLlm: () => this.metered(createLlmProvider(this.config.llm), 'plugins'),
      createVision: () => this.meteredVision(createVisionProvider(this.config.llm, this.config.vision)),
      notify: (notification) => this.announce({ ...notification, pluginId: id }),
      snapshotChanged: () => this.schedulePluginSnapshot(id),
      registerMockIntentRouter: (router) => registerMockIntentRouter(router),
    };
  }

  /** Load the plugins the user has turned on. */
  syncPlugins(): Promise<void> {
    return this.pluginManager.sync();
  }

  listPlugins(): PluginInfo[] {
    return this.pluginManager.list();
  }

  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo[]> {
    return this.pluginManager.setEnabled(id, enabled);
  }

  private schedulePluginSnapshot(id: string): void {
    if (this.pluginSnapshotTimers.has(id)) return;
    this.pluginSnapshotTimers.set(
      id,
      setTimeout(() => {
        this.pluginSnapshotTimers.delete(id);
        this.emit('pluginSnapshot', { id, snapshot: this.plugins.getSnapshot(id) });
      }, 150),
    );
  }

  getPluginSnapshot(id: string): unknown {
    return this.plugins.getSnapshot(id);
  }

  handlePluginAction(id: string, action: string, args: unknown) {
    return this.plugins.handleAction(id, action, args);
  }

  /**
   * A plugin has news for the user. It goes into the conversation and is
   * spoken only when nothing else is going on, so it never interrupts a reply.
   */
  announce(notification: PluginNotification): void {
    if (this.abort) {
      // A reply is in progress. Inserting now could separate a tool call from its
      // result in the model history, so hold it until the reply finishes.
      this.pendingAnnouncements.push(notification);
      return;
    }
    this.messages.push({
      id: nanoid(),
      role: 'assistant',
      content: notification.text,
      timestamp: Date.now(),
      status: 'complete',
    });
    this.emitSnapshot();
    if (notification.speak && !this.abort && this.state === 'idle' && !this.watchHasTheFloor()) {
      this.enqueueSpeech(splitForSpeech(notification.text));
    }
  }

  start(): void {
    logger.info('assistant', 'LYLA online');
    this.restoreSession();
    // Learn from conversations that ended while LYLA was closed, once startup has settled.
    this.learnSoonTimer = setTimeout(() => this.learnInBackground(), 20_000);
    this.learnTimer = setInterval(() => this.learnInBackground(), LEARN_INTERVAL_MS);
    this.learnTimer.unref?.();
    this.screens.start();
    this.plugins.start();
    void this.pluginManager.sync();
    this.startTelemetry();
  }

  /** While silenced (muted, or quiet for a call or fullscreen app) nothing is spoken aloud. */
  setSilenced(silenced: boolean): void {
    if (silenced === this.silenced) return;
    this.silenced = silenced;
    // Silencing the PC doesn't silence the watch.
    if (silenced && !this.watch) {
      this.stopSpeech();
      this.settleIdle();
    }
  }

  /** Pause screen sampling while the PC is locked or asleep. */
  setVisionSuspended(suspended: boolean): void {
    if (suspended) this.screens.stop();
    else this.screens.start();
  }

  /** Telemetry only refreshes while someone can see it. */
  setTelemetryActive(active: boolean): void {
    if (active === this.telemetryActive) return;
    this.telemetryActive = active;
    if (active) this.startTelemetry();
    else this.stopTelemetry();
  }

  private startTelemetry(): void {
    this.stopTelemetry();
    if (!this.telemetryActive) return;
    void this.refreshTelemetry();
    this.telemetryTimer = setInterval(() => {
      void this.refreshTelemetry();
    }, TELEMETRY_INTERVAL_MS);
  }

  private stopTelemetry(): void {
    if (this.telemetryTimer) clearInterval(this.telemetryTimer);
    this.telemetryTimer = null;
  }

  stopServices(): void {
    this.stopTelemetry();
    if (this.learnTimer) clearInterval(this.learnTimer);
    if (this.learnSoonTimer) clearTimeout(this.learnSoonTimer);
    this.learnTimer = null;
    this.learnSoonTimer = null;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    this.screens.stop();
    this.plugins.stop();
    for (const timer of this.pluginSnapshotTimers.values()) clearTimeout(timer);
    this.pluginSnapshotTimers.clear();
    this.proactive.stop();
    this.abortActive('Assistant shutting down');
  }

  getConfig(): LylaConfig {
    return this.config;
  }

  /** Today, the last 7 days and this month, priced with the user's prices. */
  getUsage(): { summary: UsageSummary; prices: LylaConfig['usage'] } {
    const now = Date.now();
    const d = new Date(now);
    const from = localDay(Math.min(new Date(d.getFullYear(), d.getMonth(), 1).getTime(), now - 6 * 86_400_000));
    const summary = summarizeUsage(this.memory.usageRows(from), this.config.usage, localDay(now));
    return { summary, prices: this.config.usage };
  }

  private metered(llm: LLMProvider, purpose: UsagePurpose): LLMProvider {
    return meteredLlm(llm, purpose, (p, usage) => this.recordUsage(p, usage));
  }

  private meteredVision(vision: VisionProvider): VisionProvider {
    return meteredVision(vision, 'vision', (p, usage) => this.recordUsage(p, usage));
  }

  private recordUsage(purpose: UsagePurpose, delta: UsageDelta): void {
    const tokens = purpose !== 'voice' && purpose !== 'speech_to_text';
    // Local models cost nothing to run, so they stay off the bill.
    if (tokens && isLocalLlm(this.config.llm)) return;
    try {
      this.memory.addUsage(localDay(Date.now()), purpose, delta);
    } catch (error) {
      logger.warn('usage', 'Could not record usage', error);
      return;
    }
    if (!this.overSpendLimit()) return;
    const today = localDay(Date.now());
    if (this.memory.getMeta('usage_limit_noted') === today) return;
    this.memory.setMeta('usage_limit_noted', today);
    void this.pushAssistant("I've reached today's spending limit, so I'll stay quiet until tomorrow unless you talk to me.");
  }

  /** Today's priced spend has reached the daily limit. */
  private overSpendLimit(): boolean {
    const limit = this.config.usage.dailyLimit;
    if (limit == null) return false;
    const today = localDay(Date.now());
    const dollars = summarizeUsage(this.memory.usageRows(today), this.config.usage, today).today.dollars;
    return dollars != null && dollars >= limit;
  }

  setConfig(config: LylaConfig): void {
    const previous = this.config.plugins;
    const memoryBefore = this.config.memory;
    this.config = config;
    if (JSON.stringify(memoryBefore) !== JSON.stringify(config.memory)) {
      this.memory.setEmbedder(createEmbedder(config.memory));
      this.emitBrain();
    }
    this.llm = this.metered(createLlmProvider(config.llm), 'chat');
    this.voice = createVoiceProvider(config.voice);
    this.stt = createSpeechToTextProvider(config.voice, config.llm);
    this.permissions.update(config.permissions);
    this.screens.setConfig(config.vision);
    this.screens.setVision(this.meteredVision(createVisionProvider(config.llm, config.vision)));
    logger.configure(config.logging);
    let enabledChanged = false;
    for (const id of new Set([...Object.keys(previous), ...Object.keys(config.plugins)])) {
      const before = previous[id];
      const after = config.plugins[id];
      if (Boolean(before?.enabled) !== Boolean(after?.enabled)) enabledChanged = true;
      if (JSON.stringify(before?.settings ?? {}) !== JSON.stringify(after?.settings ?? {})) {
        this.plugins.settingsChanged(id);
      }
    }
    if (enabledChanged) void this.pluginManager.sync();
    this.emitSnapshot();
  }

  setUiMode(mode: UiMode): void {
    this.config = { ...this.config, uiMode: mode };
    this.emitSnapshot();
  }

  getSnapshot(): AssistantSnapshot {
    return {
      state: this.state,
      messages: [...this.messages],
      activities: [...this.activities],
      telemetry: this.telemetry,
      vision: this.screens.getSnapshot(),
      activeTaskIds: [],
      listening: this.state === 'listening',
      handsFree:
        this.config.voice.alwaysListening && this.canListen()
          ? { deviceId: this.config.voice.microphoneDeviceId, sensitivity: this.config.voice.sensitivity }
          : null,
      online: true,
    };
  }

  resolveConfirm(id: string, accepted: boolean): void {
    const pending = this.pendingConfirms.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingConfirms.delete(id);
      this.emit('confirmClosed', id);
      pending.resolve(accepted);
    }
  }

  abortActive(reason = 'Stopped by user'): void {
    this.dropActive(reason);
    this.endWatchTurn();
  }

  /** Stops whatever is going on, without ending a turn from the watch. */
  private dropActive(reason = 'Stopped by user'): void {
    this.abort?.abort();
    this.abort = null;
    this.closePendingConfirms();
    this.stopSpeech();
    // A clip still being transcribed is dropped, never sent late.
    this.hearing?.abort();
    this.hearing = null;
    for (const activity of this.activities) {
      if (activity.status === 'running') {
        activity.status = 'cancelled';
        activity.finishedAt = Date.now();
      }
    }
    const last = this.messages[this.messages.length - 1];
    if (last?.role === 'assistant' && last.status === 'streaming') {
      last.status = 'cancelled';
      if (!last.content.trim()) last.content = '(stopped)';
    }
    this.setState('idle');
    this.emit('stream', { type: 'cancelled', content: reason });
    this.emitSnapshot();
  }

  async handleSlashOrMessage(text: string, from: TurnFrom = 'pc'): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    if (/^\/stop\b/i.test(trimmed) || /^stop$/i.test(trimmed)) {
      this.proactive.userMessage(trimmed);
      this.abortActive('Stopped.');
      await this.pushAssistant('Stopped. Ready when you are.');
      return;
    }

    if (/^\/settings\b/i.test(trimmed)) {
      await this.pushAssistant(
        'Open the Settings panel in the UI to configure LLM provider, personality, voice, and permissions.',
      );
      return;
    }

    await this.chat(trimmed, from);
  }

  async chat(userText: string, from: TurnFrom = 'pc'): Promise<void> {
    // A question from the watch is already the current turn.
    if (from === 'watch') this.dropActive();
    else this.abortActive();
    const abort = new AbortController();
    this.abort = abort;

    const userMessage: ChatMessage = {
      id: nanoid(),
      role: 'user',
      content: userText,
      timestamp: Date.now(),
      status: 'complete',
    };
    this.messages.push(userMessage);
    this.proactive.userMessage(userText);
    const session = this.memory.session(userMessage.timestamp);
    // A long pause ended the previous conversation: learn from it in the background.
    if (session.ended) this.learnInBackground();
    this.persist(userMessage);
    logger.conversation('user', userText);
    this.emitSnapshot();

    const assistantId = nanoid();
    const assistantMessage: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
    };
    this.messages.push(assistantMessage);
    this.setState('thinking');
    this.emit('stream', { type: 'state', state: 'thinking', messageId: assistantId });

    this.splitter = new SentenceSplitter();
    try {
      await this.runAgentLoop(assistantMessage, abort.signal);
      if (abort.signal.aborted) {
        for (const message of this.messages) {
          if (message.role === 'assistant' && message.status === 'streaming') {
            message.status = 'cancelled';
          }
        }
      } else {
        for (const message of this.messages) {
          if (message.role === 'assistant' && message.status === 'streaming') {
            message.status = 'complete';
          }
        }
      }
    } catch (error) {
      if (abort.signal.aborted) {
        for (const message of this.messages) {
          if (message.role === 'assistant' && message.status === 'streaming') {
            message.status = 'cancelled';
          }
        }
        this.setState('idle');
      } else {
        const target =
          [...this.messages].reverse().find((m) => m.role === 'assistant') ?? assistantMessage;
        target.status = 'error';
        const msg = error instanceof Error ? error.message : String(error);
        target.content = target.content || `I hit a problem: ${msg}`;
        this.setState('error');
        this.emit('stream', { type: 'error', error: msg, messageId: target.id });
        logger.error('assistant', 'Chat failed', error);
        if (this.watch) this.emit('watchNote', `I hit a problem: ${msg}`);
      }
    } finally {
      for (const message of this.messages) {
        if (message.role === 'assistant' && message.timestamp >= userMessage.timestamp && message.status === 'complete') {
          this.persist(message);
        }
      }
      this.foldOldMessages();
      const doneId =
        [...this.messages].reverse().find((m) => m.role === 'assistant')?.id ?? assistantId;
      this.emit('stream', { type: 'done', messageId: doneId });
      this.emitSnapshot();
      if (this.abort === abort) this.abort = null;
      // Added after the reply was saved above, so these notes never reach memory.
      if (!this.abort) for (const note of this.pendingNotices.splice(0)) this.addNotice(note);
      this.settleIdle();
      if (!this.abort && this.pendingAnnouncements.length) {
        const queued = this.pendingAnnouncements.splice(0);
        // Already-spoken reply takes priority; queued updates go to the chat only.
        for (const n of queued) this.announce({ ...n, speak: false });
      }
    }
  }

  /** How to use audio tags, only when her voice understands them and the moment isn't serious. */
  private voiceTagGuide(serious: boolean): string {
    return supportsVoiceTags(this.config.voice) && !serious ? VOICE_TAG_GUIDE : '';
  }

  private canSpeak(): boolean {
    const allowed = this.watch ? this.watch.voice : !this.silenced;
    return allowed && this.config.voice.enabled && this.config.voice.ttsProvider !== 'none';
  }

  private enqueueSpeech(pieces: string[]): void {
    if (!pieces.length || (this.watch && !this.watch.here)) return;
    if (this.ttsFailed || !this.canSpeak()) {
      if (this.watch) this.showOnWatch(pieces);
      return;
    }
    this.ttsQueue.push(...pieces);
    void this.pumpSpeech();
  }

  /** Without her voice, the watch shows the words. */
  private showOnWatch(pieces: string[]): void {
    for (const text of pieces) this.emit('speak', { mimeType: '', base64: '', text, to: 'watch' });
  }

  /** One text-to-speech request at a time; each clip joins the renderer's playback queue. */
  private async pumpSpeech(): Promise<void> {
    if (this.ttsBusy) return;
    this.ttsBusy = true;
    let text: string | undefined;
    while ((text = this.ttsQueue.shift()) !== undefined) {
      const signal = this.ttsAbort.signal;
      try {
        const audio = await this.voice.synthesize({
          // Other voices would read the brackets out loud.
          text: supportsVoiceTags(this.config.voice) ? text : stripVoiceTags(text),
          voiceId: this.config.voice.voiceId,
          speed: this.config.personality.speakingSpeed,
          format: this.watch ? 'pcm16k' : 'mp3',
          signal,
        });
        this.recordUsage('voice', { chars: text.length });
        if (signal.aborted || !audio.bytes.length) continue;
        this.audioPlaying = true;
        this.setState('speaking');
        this.emit('speak', {
          mimeType: audio.mimeType,
          base64: Buffer.from(audio.bytes).toString('base64'),
          text,
          to: this.watch ? 'watch' : 'pc',
        });
      } catch (error) {
        if (signal.aborted) continue;
        const unsaid = [text, ...this.ttsQueue];
        this.ttsQueue = [];
        this.ttsFailed = true;
        if (this.watch) this.showOnWatch(unsaid);
        logger.error('voice', 'TTS failed', error);
        this.notice(`I couldn't speak that aloud: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.ttsBusy = false;
    this.settleIdle();
  }

  /** Drop queued speech, cancel the request in flight, and silence the renderer. */
  private stopSpeech(): void {
    this.ttsQueue = [];
    this.ttsAbort.abort();
    this.ttsAbort = new AbortController();
    this.audioPlaying = false;
    this.ttsFailed = false;
    this.emit('stopSpeak');
  }

  /** The window, or the watch, finished everything it was given to play. */
  playbackIdle(from: TurnFrom = 'pc'): void {
    if (from !== (this.watch ? 'watch' : 'pc')) return;
    this.audioPlaying = false;
    this.settleIdle();
  }

  /** Speech-to-text is set up, so the talk key records instead of opening the window. */
  canListen(): boolean {
    return this.stt !== null;
  }

  /**
   * Hands-free heard speech. While she is answering, sound alone (a show, a game) changes nothing:
   * only a clip that turns out to hold words takes over, through chat().
   */
  heardSpeech(): void {
    if (this.replying() || this.state === 'listening' || this.watchHasTheFloor()) return;
    this.setState('listening');
  }

  /** Writing, working or still speaking a reply. */
  private replying(): boolean {
    return !!this.abort || this.audioPlaying || this.ttsBusy || this.ttsQueue.length > 0;
  }

  // ---------------------------------------------------------- the watch

  /** Speech-to-text and a voice, or which of them the watch has to do without. */
  watchMissing(): '' | 'stt' | 'voice' | 'stt,voice' {
    const { enabled, ttsProvider, apiKey, voiceId } = this.config.voice;
    const voice = enabled && ttsProvider === 'elevenlabs' && !!apiKey.trim() && !!voiceId.trim();
    if (this.stt) return voice ? '' : 'voice';
    return voice ? 'stt' : 'stt,voice';
  }

  /** The user began talking to the watch, or stopped without asking anything. */
  watchListening(on: boolean): void {
    if (on) this.abortActive('Interrupted');
    // The longest question is a minute; a little more, to send it.
    this.watchHeardUntil = on ? Date.now() + 75_000 : 0;
  }

  /** A question recorded on the watch: 16 kHz 16-bit mono sound. `voice` is false while the watch is muted. */
  async hearFromWatch(pcm: Uint8Array, options: { voice: boolean }): Promise<void> {
    this.abortActive('Interrupted');
    this.watch = { voice: options.voice, here: true };
    this.watchHeardUntil = 0;
    if (!this.stt) {
      this.notice('I can\'t hear you yet — set up Settings → Speech to text on your PC.');
      return;
    }
    await this.hear({ bytes: pcmToWav(pcm, 16000), mimeType: 'audio/wav', durationMs: pcm.length / 32 }, 'watch');
    // For words that start no reply, such as "stop".
    this.settleIdle();
  }

  /** The watch is no longer there. What she is doing carries on, but nothing more is said. */
  watchGone(): void {
    this.watchHeardUntil = 0;
    if (!this.watch) return;
    this.watch.here = false;
    this.stopSpeech();
    this.settleIdle();
  }

  private endWatchTurn(): void {
    if (!this.watch) return;
    this.watch = null;
    this.emit('watchDone');
  }

  /** Hands-free would otherwise answer what is said to the watch, and what she says there. */
  private watchHasTheFloor(): boolean {
    return !!this.watch || Date.now() < this.watchHeardUntil;
  }

  /** Done with a clip that brought no message: back to idle unless a reply is still going. */
  private doneHearing(): void {
    if (this.state === 'listening') this.setState('idle');
    this.settleIdle();
  }

  /** The mic opened. Whatever she was saying, writing or about to send is dropped (barge-in). */
  startListening(): void {
    this.abortActive('Interrupted');
    this.setState('listening');
  }

  /** The hands-free hotkey: `save` stores the new setting (the main process owns saving config). */
  toggleHandsFree(save: (on: boolean) => void): void {
    const on = !this.config.voice.alwaysListening;
    if (on && !this.canListen()) {
      this.notice('Speech-to-text is off — turn it on in Settings → Speech to text.');
      return;
    }
    save(on);
    this.notice(`Hands-free listening is ${on ? 'on' : 'off'}.`);
  }

  cancelListening(): void {
    if (this.state === 'listening') this.setState('idle');
  }

  /** A recorded clip from the renderer: transcribe it and send the words as the user's message. */
  async hear(clip: unknown, from: TurnFrom = 'pc'): Promise<void> {
    const checked = checkClip(clip);
    // Always-on listening picks up shows and games; only a deliberate press reports an empty clip.
    const handsFree = (clip as { source?: unknown } | null)?.source === 'hands-free';
    if (handsFree && this.watchHasTheFloor()) return;
    if (!checked.ok || !this.stt) {
      this.doneHearing();
      if (!checked.ok && checked.reason === 'too-short') return;
      if (!checked.ok) logger.warn('voice', 'Recording failed', checked.message);
      this.notice(`I couldn't hear that: ${checked.ok ? 'speech-to-text is not set up' : checked.message}`);
      return;
    }
    const hearing = new AbortController();
    this.hearing = hearing;
    if (!this.replying()) this.setState('thinking');
    let text: string;
    try {
      text = await this.stt.transcribe(checked.bytes, checked.mimeType, hearing.signal);
      this.recordUsage('speech_to_text', { audioMs: checked.durationMs });
    } catch (error) {
      if (this.hearing !== hearing) return;
      this.hearing = null;
      logger.warn('voice', 'Transcription failed', error);
      this.notice(`I couldn't hear that: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // Pressing the talk key again while this was transcribing dropped it.
    if (this.hearing !== hearing) return;
    this.hearing = null;
    if (!text.trim()) {
      if (handsFree) this.doneHearing();
      else this.notice("I didn't catch that.");
      return;
    }
    await this.handleSlashOrMessage(text, from);
  }

  /** Back to idle once nothing is being written, made or played. An error or listening state stays. */
  private settleIdle(): void {
    if (this.abort || this.hearing || this.ttsBusy || this.ttsQueue.length || this.audioPlaying) return;
    this.endWatchTurn();
    if (this.state === 'listening' || this.state === 'error') return;
    this.setState('idle');
  }

  /** A short note in the chat that is never saved to memory. */
  private notice(content: string): void {
    if (this.watch) this.emit('watchNote', content);
    if (this.abort) {
      this.pendingNotices.push(content);
      return;
    }
    this.addNotice(content);
  }

  private addNotice(content: string): void {
    this.messages.push({ id: nanoid(), role: 'assistant', content, timestamp: Date.now(), status: 'complete' });
    this.settleIdle();
    this.emitSnapshot();
  }

  private async runAgentLoop(assistantMessage: ChatMessage, signal: AbortSignal): Promise<void> {
    const personalityCtx = detectSeriousIntent(
      this.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '',
    );
    const memory = await this.memoryContext(signal);

    let currentAssistant = assistantMessage;

    // Multi-step tool loop (bounded); the last step must answer, so a turn never ends in silence.
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal.aborted) return;
      const lastStep = step === MAX_TOOL_STEPS - 1;

      const visual = this.screens.getRecentVisualContext(VISUAL_CONTEXT_MAX_AGE_MS);
      // The stable part comes first so providers can cache it across turns;
      // memories and what was last seen change every turn and come after.
      const system = [
        buildSystemPrompt(this.config.personality, this.config.user, personalityCtx),
        this.voiceTagGuide(personalityCtx.serious),
        memory.core,
        '',
        `LLM provider: ${this.config.llm.provider} (${this.config.llm.model || 'default'}).`,
        '',
        `Vision mode: ${this.config.vision.enabled ? this.config.vision.mode : 'disabled'}.`,
        'Default vision is on-demand: capture a screen only when the user asks you to look.',
        'Use get_screens, get_active_window, capture_screen, capture_window, or capture_region for visual questions like "what\'s on my screen", "look at the left monitor", or "explain this".',
        'Pass the user\'s question to the capture tool when they want something on screen explained.',
        'When a latest visual context is present below, you have looked at the screen. Answer from it. Do not say you cannot see the screen.',
        'Without one, you have not looked recently: capture again before describing what is on screen now.',
        'Do not invent text that was not in that context. Do not claim you researched the web unless a search tool ran.',
        ...this.plugins.promptHints(),
      ]
        .filter((line) => line !== '')
        .join('\n');
      const volatile = [
        lastStep ? LAST_STEP_NOTE : '',
        memory.volatile,
        mediaContext(this.playing.filter((m) => !this.screens.isExcluded(m.app, m.title))),
        visual
          ? `Latest visual context (what you saw ${describeAge(visual.ageMs)}):\n${formatVisualContextForPrompt(visual.context)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const llmMessages = this.buildLlmMessages(system, volatile);
      const pendingToolCalls: Array<{ id: string; name: string; arguments: string }> = [];
      let stepContent = '';

      this.setState(step === 0 ? 'thinking' : 'working');

      for await (const event of this.llm.completeStream({
        messages: llmMessages,
        tools: this.tools.toLlmTools(),
        signal,
      })) {
        if (signal.aborted) return;
        if (event.type === 'token' && event.token) {
          this.setState('speaking');
          stepContent += event.token;
          if (this.splitter) this.enqueueSpeech(this.splitter.push(event.token));
          currentAssistant.content = stepContent;
          this.emit('stream', {
            type: 'token',
            content: event.token,
            messageId: currentAssistant.id,
          });
          this.emitSnapshot();
        } else if (event.type === 'tool_call' && event.toolCall) {
          pendingToolCalls.push(event.toolCall);
        } else if (event.type === 'error') {
          throw new Error(event.error || 'Unknown LLM error');
        }
      }
      // The rest of this step is spoken too, such as "Let me look." before a tool call.
      if (this.splitter) this.enqueueSpeech(this.splitter.flush());

      if (!pendingToolCalls.length || lastStep) {
        // Tools asked for on the last step are not run: say so instead of stopping without a word.
        const outOfSteps = pendingToolCalls.length ? OUT_OF_STEPS : '';
        currentAssistant.content =
          [stepContent.trim(), outOfSteps].filter(Boolean).join(' ') || currentAssistant.content || "I'm here. Tell me what you need.";
        if (outOfSteps && this.splitter) this.enqueueSpeech(splitForSpeech(outOfSteps));
        currentAssistant.status = 'complete';
        logger.conversation('assistant', currentAssistant.content);
        return;
      }

      // OpenAI requires an assistant message with tool_calls before any tool results.
      currentAssistant.content = stepContent;
      currentAssistant.toolCalls = pendingToolCalls;
      currentAssistant.status = 'complete';
      this.emitSnapshot();

      for (const call of pendingToolCalls) {
        if (signal.aborted) return;
        const resultText = await this.executeToolCall(call, signal);
        this.messages.push({
          id: nanoid(),
          role: 'tool',
          content: resultText,
          timestamp: Date.now(),
          toolName: call.name,
          toolCallId: call.id,
          status: 'complete',
        });
      }

      if (this.config.llm.provider === 'mock' && stepContent.trim()) {
        logger.conversation('assistant', currentAssistant.content);
        return;
      }

      // Fresh assistant turn to summarize / continue after tool results.
      currentAssistant = {
        id: nanoid(),
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        status: 'streaming',
      };
      this.messages.push(currentAssistant);
      this.emitSnapshot();
    }
  }

  /**
   * Build OpenAI-compatible history. Every tool result must follow the
   * assistant turn that called it, and every tool call needs its result, so
   * orphans on either side are dropped (a cut at the history limit or a
   * stopped reply can leave them).
   */
  private buildLlmMessages(system: string, volatile = ''): LlmMessage[] {
    const eligible = this.messages
      .filter((m) => m.status !== 'cancelled')
      .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool')
      .filter((m) => !(m.role === 'assistant' && !m.content && !m.toolCalls?.length));

    // Only the latest turn's tool results stay whole; earlier ones shrink to a
    // line, so a few screen readings do not push the conversation out.
    let lastUser = -1;
    eligible.forEach((m, i) => {
      if (m.role === 'user') lastUser = i;
    });
    const shrunk = eligible.map((m, i) =>
      m.role === 'tool' && i < lastUser && m.content.length > OLD_TOOL_RESULT_CHARS
        ? { ...m, content: `${m.content.slice(0, OLD_TOOL_RESULT_CHARS)}… (shortened)` }
        : m,
    );

    // Newest first until the token budget is spent; the rest is in the running summary.
    let tokens = 0;
    let start = shrunk.length;
    while (start > 0) {
      const m = shrunk[start - 1];
      const cost = estimateTokens(m.content) + estimateTokens(JSON.stringify(m.toolCalls ?? '')) + 4;
      if (tokens + cost > HISTORY_TOKENS && shrunk.length - start >= 2) break;
      tokens += cost;
      start -= 1;
    }
    const history = shrunk.slice(start);
    this.windowStart = history[0]?.timestamp ?? Date.now();

    const sanitized: ChatMessage[] = [];
    const openToolCallIds = new Set<string>();

    for (const message of history) {
      if (message.role === 'assistant') {
        openToolCallIds.clear();
        for (const call of message.toolCalls ?? []) openToolCallIds.add(call.id);
        sanitized.push(message);
        continue;
      }
      if (message.role === 'tool') {
        if (message.toolCallId && openToolCallIds.has(message.toolCallId)) {
          sanitized.push(message);
          openToolCallIds.delete(message.toolCallId);
        }
        continue;
      }
      openToolCallIds.clear();
      sanitized.push(message);
    }

    // Drop tool calls whose results never arrived.
    const complete: ChatMessage[] = [];
    for (let i = 0; i < sanitized.length; i++) {
      const message = sanitized[i];
      if (message.role !== 'assistant' || !message.toolCalls?.length) {
        complete.push(message);
        continue;
      }
      const answered = new Set<string>();
      for (let j = i + 1; j < sanitized.length && sanitized[j].role === 'tool'; j++) {
        if (sanitized[j].toolCallId) answered.add(sanitized[j].toolCallId!);
      }
      const toolCalls = message.toolCalls.filter((call) => answered.has(call.id));
      if (toolCalls.length === message.toolCalls.length) complete.push(message);
      else if (toolCalls.length) complete.push({ ...message, toolCalls });
      else if (message.content) complete.push({ ...message, toolCalls: undefined });
    }

    return [
      { role: 'system', content: system },
      ...(volatile ? [{ role: 'system' as const, content: volatile }] : []),
      ...complete.map((m) => ({
        role: m.role as LlmMessage['role'],
        content: m.content,
        name: m.toolName,
        toolCallId: m.toolCallId,
        toolCalls: m.toolCalls,
      })),
    ];
  }

  private async executeToolCall(
    call: { id: string; name: string; arguments: string },
    signal: AbortSignal,
  ): Promise<string> {
    const tool = this.tools.get(call.name);
    const activity: ToolActivity = {
      id: call.id,
      name: call.name,
      description: tool?.activityLabel ?? humanizeTool(call.name),
      status: 'running',
      startedAt: Date.now(),
    };
    this.activities = [activity, ...this.activities].slice(0, 30);
    this.setState('working');
    this.emit('stream', { type: 'activity', activity });
    this.emitSnapshot();

    if (!tool) {
      activity.status = 'error';
      activity.error = `Unknown tool: ${call.name}`;
      activity.finishedAt = Date.now();
      this.emit('stream', { type: 'activity', activity });
      return `Error: unknown tool ${call.name}`;
    }

    const decision = this.permissions.evaluate(tool.permission);
    if (!decision.allowed) {
      activity.status = 'error';
      activity.error = decision.reason;
      activity.finishedAt = Date.now();
      this.emit('stream', { type: 'activity', activity });
      return `Permission denied: ${decision.reason}`;
    }

    let args: unknown = {};
    try {
      args = call.arguments ? JSON.parse(call.arguments) : {};
    } catch {
      activity.status = 'error';
      activity.error = 'Invalid tool arguments JSON';
      activity.finishedAt = Date.now();
      this.emit('stream', { type: 'activity', activity });
      return 'Error: invalid tool arguments';
    }

    const parsed = tool.inputSchema.safeParse(args);
    if (!parsed.success) {
      activity.status = 'error';
      activity.error = parsed.error.message;
      activity.finishedAt = Date.now();
      this.emit('stream', { type: 'activity', activity });
      return `Error: ${parsed.error.message}`;
    }

    try {
      const result = await tool.execute(parsed.data, {
        signal,
        confirm: async (message, options) => {
          if (options?.required) return this.askConfirm(message);
          if (!decision.requiresConfirmation && !/remember|forget/i.test(message)) {
            return true;
          }
          return this.askConfirm(message);
        },
      });
      activity.status = result.ok ? 'success' : 'error';
      activity.error = result.error;
      activity.finishedAt = Date.now();
      this.emit('stream', { type: 'activity', activity });
      this.emitSnapshot();
      logger.info('tool', `${call.name} ${result.ok ? 'ok' : 'fail'}`, {
        error: result.error,
      });
      return result.ok ? result.output : `Error: ${result.error || 'Tool failed'}`;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      activity.status = 'error';
      activity.error = msg;
      activity.finishedAt = Date.now();
      this.emit('stream', { type: 'activity', activity });
      return `Error: ${msg}`;
    }
  }

  private askConfirm(message: string): Promise<boolean> {
    const id = nanoid();
    return new Promise((resolve) => {
      // Unanswered confirmations are declined after a minute.
      const timer = setTimeout(() => {
        if (!this.pendingConfirms.has(id)) return;
        this.pendingConfirms.delete(id);
        this.emit('confirmClosed', id);
        resolve(false);
      }, 60_000);
      this.pendingConfirms.set(id, { resolve, timer });
      this.setState('warning');
      this.emit('confirm', { id, message, from: this.watch ? 'watch' : 'pc' });
    });
  }

  /** Decline every open confirmation and tell the UI to close it. */
  private closePendingConfirms(): void {
    for (const [id, pending] of this.pendingConfirms) {
      clearTimeout(pending.timer);
      this.emit('confirmClosed', id);
      pending.resolve(false);
    }
    this.pendingConfirms.clear();
  }

  // ------------------------------------------------------------- memory

  /** The model for summaries and learning, or null on the offline mock brain. */
  private backgroundLlm(): LLMProvider | null {
    const llm = this.config.llm;
    if (llm.provider === 'mock') return null;
    const model = this.config.memory.backgroundModel.trim();
    return this.metered(model ? createLlmProvider({ ...llm, model }) : this.llm, 'memory');
  }

  private learnInBackground(): void {
    if (!this.config.memory.autoLearn) return;
    void this.learner.learnPending().then(() => this.emitBrain());
  }

  /** Save a chat message to the current session. */
  private persist(message: ChatMessage): void {
    if (message.role !== 'user' && message.role !== 'assistant') return;
    if (!message.content.trim()) return;
    try {
      const session = this.memory.session(message.timestamp);
      this.memory.saveMessage({
        id: message.id,
        sessionId: session.id,
        role: message.role,
        content: stripVoiceTags(message.content),
        createdAt: message.timestamp,
      });
    } catch (error) {
      logger.warn('memory', 'Could not save a message', error);
    }
  }

  /** After a restart within the same conversation, show it again. */
  private restoreSession(): void {
    try {
      const session = this.memory.session();
      // A new session: the previous one is learned from by the startup pass.
      if (session.isNew) return;
      const restored = this.memory.sessionMessages(session.id, RESTORE_MESSAGES).map(
        (m): ChatMessage => ({ id: m.id, role: m.role, content: m.content, timestamp: m.createdAt, status: 'complete' }),
      );
      this.messages = [...restored, ...this.messages];
      this.emitSnapshot();
    } catch (error) {
      logger.warn('memory', 'Could not restore the conversation', error);
    }
  }

  /** Messages that slid out of the context window go into the running summary. */
  private foldOldMessages(): void {
    try {
      const session = this.memory.session();
      const info = this.memory.getSession(session.id);
      if (!info) return;
      const dropped = this.memory
        .sessionMessages(session.id)
        .filter((m) => m.createdAt < this.windowStart && m.createdAt > info.summarizedUntil);
      if (dropped.length >= SUMMARY_BATCH) void this.learner.updateRollingSummary(session.id, dropped);
    } catch (error) {
      logger.warn('memory', 'Could not check the running summary', error);
    }
  }

  /**
   * What she remembers for this turn: core notes (stable, cached with the
   * system prompt) and, per turn, the running summary, relevant facts, and
   * relevant or recent conversations.
   */
  private async memoryContext(signal: AbortSignal): Promise<{ core: string; volatile: string }> {
    const userTurns = this.messages.filter((m) => m.role === 'user').slice(-3);
    // The last few turns, not just the last message: "what about her?" needs context.
    const query = userTurns.map((m) => m.content).join('\n');
    const core = this.coreMemoryText();

    let facts: MemoryFact[] = [];
    try {
      facts = signal.aborted ? [] : await this.memory.recall(query, { budgetTokens: MEMORY_TOKENS });
    } catch (error) {
      logger.warn('memory', 'Recall failed', error);
    }
    this.usedFacts = facts;
    this.emitBrain();

    const session = this.memory.getSession(this.memory.session().id);
    const episodes = this.relevantEpisodes(query);
    const parts = [
      session?.rollingSummary ? `Earlier in this conversation (summary):\n${session.rollingSummary}` : '',
      facts.length ? `Things you remember that may be relevant:\n${formatFacts(facts)}` : 'No remembered facts seem relevant right now.',
      episodes.length
        ? `Past conversations:\n${episodes.map((e) => `- ${describeDay(e.endedAt)}: ${e.summary}${e.openThreads.length ? ` Open: ${e.openThreads.join('; ')}.` : ''}`).join('\n')}`
        : '',
    ].filter(Boolean);
    return { core, volatile: parts.join('\n\n') };
  }

  /** The user's core notes for the system prompt, or '' when there are none. */
  private coreMemoryText(): string {
    const core = this.memory.getCore();
    const lines = [
      core.about_you && `About the user:\n${core.about_you}`,
      core.relationship && `Your relationship with the user:\n${core.relationship}`,
      core.goals && `The user's current goals:\n${core.goals}`,
    ].filter(Boolean);
    return lines.length ? `\nCore memory (always true unless the user says otherwise):\n${lines.join('\n')}` : '';
  }

  /** Conversations that match what is being said, plus the last one if it was recent. */
  private relevantEpisodes(query: string): MemoryEpisode[] {
    const found = this.memory.searchEpisodes(query, 2);
    const last = this.memory.episodes(1)[0];
    if (last && Date.now() - last.endedAt < 3 * 24 * 60 * 60_000 && !found.some((e) => e.id === last.id)) {
      found.unshift(last);
    }
    return found.slice(0, 3);
  }

  brainSnapshot(): BrainSnapshot {
    const embedder = this.memory.getEmbedder();
    return {
      used: this.usedFacts,
      pending: this.memory.pending(),
      core: this.memory.getCore(),
      stats: this.memory.stats(),
      embeddings: !embedder ? 'off' : embedder instanceof OllamaEmbedder && !embedder.available ? 'unavailable' : 'ready',
      learning: this.learner.busy,
    };
  }

  private emitBrain(): void {
    try {
      this.emit('brain', this.brainSnapshot());
    } catch (error) {
      logger.warn('memory', 'Could not read memory for the Brain panel', error);
    }
  }

  /** Requests from the Brain panel. */
  async handleBrain(request: BrainRequest): Promise<unknown> {
    switch (request.action) {
      case 'get':
        return this.brainSnapshot();
      case 'search':
        return request.query.trim()
          ? this.memory.search(request.query, 50, request.includeArchived)
          : this.memory.list('active', 200);
      case 'episodes':
        return this.memory.episodes(request.limit ?? 30);
      case 'forget':
        this.memory.forgetIds([request.id]);
        this.usedFacts = this.usedFacts.filter((f) => f.id !== request.id);
        break;
      case 'pin':
        this.memory.setPinned(request.id, request.pinned);
        break;
      case 'approve':
        this.memory.approve(request.id);
        break;
      case 'reject':
        this.memory.reject(request.id);
        break;
      case 'setCore':
        this.memory.setCore(request.section, request.content);
        break;
      case 'learnNow':
        await this.learner.learnPending();
        break;
      case 'export':
        return this.memory.exportAll();
      case 'wipe':
        this.memory.wipe();
        this.usedFacts = [];
        break;
    }
    const snapshot = this.brainSnapshot();
    this.emit('brain', snapshot);
    return snapshot;
  }

  private async pushAssistant(content: string): Promise<void> {
    this.messages.push({
      id: nanoid(),
      role: 'assistant',
      content,
      timestamp: Date.now(),
      status: 'complete',
    });
    this.emitSnapshot();
  }

  private setState(state: AssistantState): void {
    if (state === this.state) return;
    this.state = state;
    this.emit('state', state);
  }

  /** Send a snapshot soon. Calls within SNAPSHOT_INTERVAL_MS share one. */
  private emitSnapshot(): void {
    if (this.snapshotTimer) return;
    const wait = SNAPSHOT_INTERVAL_MS - (Date.now() - this.lastSnapshotAt);
    if (wait <= 0) {
      this.flushSnapshot();
      return;
    }
    this.snapshotTimer = setTimeout(() => this.flushSnapshot(), wait);
  }

  private flushSnapshot(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    this.lastSnapshotAt = Date.now();
    this.trimMessages();
    this.emit('snapshot', this.getSnapshot());
  }

  /** Drop the oldest messages past the cap, but never one still being written. */
  private trimMessages(): void {
    const excess = this.messages.length - MAX_MESSAGES_IN_MEMORY;
    if (excess <= 0) return;
    let cut = 0;
    while (cut < excess && this.messages[cut]?.status !== 'streaming') cut++;
    if (cut) this.messages.splice(0, cut);
  }

  private async refreshTelemetry(): Promise<void> {
    try {
      this.telemetry = await collectTelemetry();
      this.emit('telemetry', this.telemetry);
    } catch (error) {
      logger.warn('telemetry', 'Failed to collect telemetry', error);
    }
  }
}

function describeAge(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
}

function humanizeTool(name: string): string {
  const map: Record<string, string> = {
    get_system_status: 'Checking system status',
    open_application: 'Opening application',
    web_search: 'Searching the web',
    read_web_page: 'Reading a web page',
    switch_browser_tab: 'Switching browser tab',
    manage_window: 'Managing a window',
    open_browser_tab: 'Opening a browser tab',
    close_browser_tab: 'Closing a browser tab',
    browser_page: 'Using the browser page',
    memory_remember: 'Storing memory',
    memory_recall: 'Recalling memory',
    memory_forget: 'Forgetting memory',
    get_current_time: 'Checking the time',
    get_screens: 'Listing displays',
    get_active_window: 'Checking the active window',
    capture_screen: 'Looking at the screen',
    capture_window: 'Looking at the window',
    capture_region: 'Looking at a screen region',
  };
  return map[name] ?? name.replace(/_/g, ' ');
}

function createEmbedder(config: MemoryConfig): OllamaEmbedder | null {
  return config.embeddings === 'ollama' && config.embeddingModel.trim()
    ? new OllamaEmbedder(config.embeddingModel.trim(), config.ollamaUrl || 'http://127.0.0.1:11434')
    : null;
}

/** "today", "yesterday", or a short date. */
function describeDay(at: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(at) === day(now)) return 'Earlier today';
  if (day(at) === day(now - 24 * 60 * 60_000)) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

import { EventEmitter } from 'eventemitter3';
import { nanoid } from 'nanoid';
import type {
  AssistantSnapshot,
  AssistantState,
  ChatMessage,
  LylaConfig,
  SpeakPayload,
  StreamChunk,
  SystemTelemetry,
  ToolActivity,
  UiMode,
} from '../shared/types';
import { createLlmProvider, type LLMProvider, type LlmMessage } from '../ai/llm/provider';
import { createVisionProvider } from '../vision/understand/provider';
import { formatVisualContextForPrompt } from '../vision/context';
import {
  createVoiceProvider,
  textForSpeech,
  type VoiceProvider,
} from '../ai/speech/providers';
import { buildSystemPrompt, describePersonality, detectSeriousIntent } from './personality';
import { MemoryStore } from './memory';
import { PermissionGuard } from './permissions';
import { ToolRegistry } from '../tools/types';
import { collectTelemetry, registerBuiltinTools } from '../tools/builtin';
import { registerVisionTools } from '../tools/vision';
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

/** Most recent chat messages sent to the model each step. */
const HISTORY_LIMIT = 24;

/**
 * A screen reading older than this is left out of the system prompt, so LYLA
 * does not describe a screen that has since changed. The reading itself stays
 * in the conversation as the capture tool's result.
 */
export const VISUAL_CONTEXT_MAX_AGE_MS = 2 * 60_000;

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
  confirm: (payload: { id: string; message: string }) => void;
  /** A confirmation ended without the user answering (timeout, Stop, or a new message). */
  confirmClosed: (id: string) => void;
  speak: (payload: SpeakPayload) => void;
  stopSpeak: () => void;
  pluginSnapshot: (payload: { id: string; snapshot: unknown }) => void;
  /** Plugin state or settings changed outside the Settings dialog; persist this config. */
  configChanged: (config: LylaConfig) => void;
  /** Installed/enabled/active plugins changed. */
  pluginsChanged: (plugins: PluginInfo[]) => void;
}

export interface AssistantOptions {
  screenManager?: ScreenManager;
  /** Memory file. Without one, memory goes under the working folder (tests and scripts). */
  memoryPath?: string;
  /** Where installed plugins are found and loaded. Without one, no plugins run. */
  pluginSource?: PluginSource;
  /** URL the renderer imports a plugin's renderer.js from. */
  pluginRendererUrl?: (id: string, file: string, version: string) => string | null;
}

export class LylaAssistant extends EventEmitter<AssistantEvents> {
  private config: LylaConfig;
  private llm: LLMProvider;
  private voice: VoiceProvider;
  private memory: MemoryStore;
  private permissions: PermissionGuard;
  private tools = new ToolRegistry();
  private messages: ChatMessage[] = [];
  private activities: ToolActivity[] = [];
  private state: AssistantState = 'idle';
  private telemetry: SystemTelemetry | null = null;
  private abort: AbortController | null = null;
  private pendingConfirms = new Map<string, { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>();
  private telemetryTimer: NodeJS.Timeout | null = null;
  private telemetryActive = true;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSnapshotAt = 0;
  private screens: ScreenManager;
  private plugins: PluginHost;
  private pluginManager: PluginManager;
  private pluginSnapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingAnnouncements: PluginNotification[] = [];

  constructor(config: LylaConfig, options: AssistantOptions = {}) {
    super();
    this.config = config;
    this.llm = createLlmProvider(config.llm);
    this.voice = createVoiceProvider(config.voice);
    this.memory = new MemoryStore(options.memoryPath);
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
    this.screens.setVision(createVisionProvider(config.llm, config.vision));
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
    logger.configure(config.logging);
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
      createLlm: () => createLlmProvider(this.config.llm),
      createVision: () => createVisionProvider(this.config.llm, this.config.vision),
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
    if (notification.speak && !this.abort && this.state === 'idle') {
      void this.speak(notification.text);
    }
  }

  start(): void {
    logger.info('assistant', 'LYLA online');
    this.screens.start();
    this.plugins.start();
    void this.pluginManager.sync();
    this.startTelemetry();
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
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    this.screens.stop();
    this.plugins.stop();
    for (const timer of this.pluginSnapshotTimers.values()) clearTimeout(timer);
    this.pluginSnapshotTimers.clear();
    this.abortActive('Assistant shutting down');
  }

  getConfig(): LylaConfig {
    return this.config;
  }

  setConfig(config: LylaConfig): void {
    const previous = this.config.plugins;
    this.config = config;
    this.llm = createLlmProvider(config.llm);
    this.voice = createVoiceProvider(config.voice);
    this.permissions.update(config.permissions);
    this.screens.setConfig(config.vision);
    this.screens.setVision(createVisionProvider(config.llm, config.vision));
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
      online: true,
    };
  }

  resolveConfirm(id: string, accepted: boolean): void {
    const pending = this.pendingConfirms.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingConfirms.delete(id);
      pending.resolve(accepted);
    }
  }

  abortActive(reason = 'Stopped by user'): void {
    this.abort?.abort();
    this.abort = null;
    this.closePendingConfirms();
    void this.voice.stop();
    this.emit('stopSpeak');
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

  async handleSlashOrMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    if (/^\/stop\b/i.test(trimmed) || /^stop$/i.test(trimmed)) {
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

    await this.chat(trimmed);
  }

  async chat(userText: string): Promise<void> {
    this.abortActive();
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
        const spoken = [...this.messages]
          .reverse()
          .find((m) => m.role === 'assistant' && m.content.trim() && m.status === 'complete');
        if (spoken) {
          await this.speak(spoken.content, abort.signal);
        } else {
          this.setState('idle');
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
      }
    } finally {
      const doneId =
        [...this.messages].reverse().find((m) => m.role === 'assistant')?.id ?? assistantId;
      this.emit('stream', { type: 'done', messageId: doneId });
      this.emitSnapshot();
      if (this.abort === abort) this.abort = null;
      if (!this.abort && this.pendingAnnouncements.length) {
        const queued = this.pendingAnnouncements.splice(0);
        // Already-spoken reply takes priority; queued updates go to the chat only.
        for (const n of queued) this.announce({ ...n, speak: false });
      }
    }
  }

  private async speak(raw: string, signal?: AbortSignal): Promise<void> {
    if (!this.config.voice.enabled || this.config.voice.ttsProvider === 'none') {
      this.setState('idle');
      return;
    }
    const text = textForSpeech(raw);
    if (!text || signal?.aborted) {
      this.setState('idle');
      return;
    }

    try {
      this.setState('speaking');
      const audio = await this.voice.synthesize({
        text,
        voiceId: this.config.voice.voiceId,
        speed: this.config.personality.speakingSpeed,
        signal,
      });
      if (signal?.aborted || !audio.bytes.length) {
        this.setState('idle');
        return;
      }
      const base64 = Buffer.from(audio.bytes).toString('base64');
      this.emit('speak', { mimeType: audio.mimeType, base64, text });
      // Renderer owns playback duration; return to idle once audio is handed off.
      this.setState('idle');
    } catch (error) {
      if (signal?.aborted) {
        this.setState('idle');
        return;
      }
      const msg = error instanceof Error ? error.message : String(error);
      logger.error('voice', 'TTS failed', error);
      this.messages.push({
        id: nanoid(),
        role: 'assistant',
        content: `I couldn't speak that aloud: ${msg}`,
        timestamp: Date.now(),
        status: 'complete',
      });
      this.setState('idle');
      this.emitSnapshot();
    }
  }

  private async runAgentLoop(assistantMessage: ChatMessage, signal: AbortSignal): Promise<void> {
    const personalityCtx = detectSeriousIntent(
      this.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '',
    );
    const memoryBlock = this.memory.toPromptBlock(
      this.messages.filter((m) => m.role === 'user').at(-1)?.content,
    );

    let currentAssistant = assistantMessage;

    // Multi-step tool loop (bounded)
    for (let step = 0; step < 4; step++) {
      if (signal.aborted) return;

      const visual = this.screens.getRecentVisualContext(VISUAL_CONTEXT_MAX_AGE_MS);
      // The stable part comes first so providers can cache it across turns;
      // memories and what was last seen change every turn and come after.
      const system = [
        buildSystemPrompt(this.config.personality, this.config.user, personalityCtx),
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
        `Relevant memories:\n${memoryBlock}`,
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

      if (!pendingToolCalls.length) {
        currentAssistant.content = stepContent || currentAssistant.content || "I'm here. Tell me what you need.";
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
    const history = this.messages
      .filter((m) => m.status !== 'cancelled')
      .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool')
      .filter((m) => !(m.role === 'assistant' && !m.content && !m.toolCalls?.length))
      .slice(-HISTORY_LIMIT);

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
      this.emit('confirm', { id, message });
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

/** Emulator AI plugin types. These belong to the plugin, not to LYLA core. */

/** How much Lyla may do on its own while supervising Emulator AI. */
export type SupervisionMode = 'passive' | 'advisory' | 'autonomous';

/** Emulator AI run mode, as named by its API. */
export type EmulatorRunMode = 'agent' | 'team';

/** When Lyla speaks gameplay updates aloud. */
export type SpokenUpdates = 'off' | 'important' | 'all';

export interface EmulatorAiSupervisionConfig {
  mode: SupervisionMode;
  /** How often the supervisor reviews the run. */
  intervalMs: number;
  /** Minimum gap between two hints Lyla sends on its own. */
  interventionCooldownMs: number;
  /** A hint that matches one sent within this window is not sent again. */
  duplicateWindowMs: number;
  /** Model calls the supervisor may make per hour. */
  maxModelRequestsPerHour: number;
  /** Hints the supervisor may send per hour in autonomous mode. */
  maxInterventionsPerHour: number;
  /** Read the game screenshot with a vision model when one is available. */
  useVision: boolean;
  /**
   * Allows game screenshots and gameplay history to go to cloud model providers
   * (OpenAI, Anthropic). Off by default: only local models (Ollama) see them.
   */
  allowCloudModels: boolean;
}

/** LYLA as the player: she makes the in-game decisions; the Emulator AI team carries them out. */
export interface EmulatorAiDirectorConfig {
  enabled: boolean;
  /** Even without a key moment, LYLA weighs in at least this often. */
  checkInSeconds: number;
  /** Model calls the director may make per hour. */
  maxDecisionsPerHour: number;
  /** Comment on the game in character (chat, and voice per spoken updates). */
  commentary: boolean;
}

export interface EmulatorAiConfig {
  /** Always true while the plugin runs; LYLA only activates it when the user turned it on. */
  enabled: boolean;
  /** Base URL of the Emulator AI integration, without the /api/v1 prefix. */
  baseUrl: string;
  /** Bearer token from Emulator AI's [integration] settings. */
  token: string;
  requestTimeoutMs: number;
  /** Status and event polling interval while connected. */
  pollIntervalMs: number;
  /** Upper bound for reconnect backoff while disconnected. */
  maxReconnectDelayMs: number;
  /** Preferred run mode when a start request does not name one. */
  defaultMode: EmulatorRunMode;
  spokenUpdates: SpokenUpdates;
  supervision: EmulatorAiSupervisionConfig;
  director: EmulatorAiDirectorConfig;
  /** Added to the game notes of every run LYLA starts. */
  runNotes: string;
  /** Character creation sheets as JSON (see games.ts). Kept in the user's config, never shipped. */
  gameSheets: string;
}

export type EmulatorConnectionState =
  | 'disabled'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'unauthorized'
  | 'incompatible';

export interface EmulatorAiProfileSummary {
  gameCode: string;
  gameTitle: string;
  goal: string;
  mode: EmulatorRunMode | string;
}

export interface EmulatorAiRunSummary {
  active: boolean;
  state: string;
  runId: string | null;
  mode: string | null;
  goal: string | null;
  profileCode: string | null;
  currentStep: number | null;
  stepThrough: boolean;
  outcome?: string | null;
  stopReason?: string | null;
}

export interface EmulatorAiEventSummary {
  id: number;
  timestamp: string;
  type: string;
  level: string;
  message: string;
}

export interface EmulatorAiSuggestion {
  id: string;
  message: string;
  reason: string;
  createdAt: number;
}

export interface EmulatorAiScreenshot {
  mimeType: string;
  base64: string;
  capturedAt: string;
  width: number | null;
  height: number | null;
}

export interface EmulatorAiDirectorDecision {
  at: number;
  step: number | null;
  reason: string;
  direction: string | null;
  commentary: string | null;
}

export interface EmulatorAiSnapshot {
  enabled: boolean;
  connection: EmulatorConnectionState;
  connectionDetail: string | null;
  apiVersion: string | null;
  applicationVersion: string | null;
  baseUrl: string;
  features: Record<string, boolean | string>;
  modes: string[];
  profiles: EmulatorAiProfileSummary[];
  run: EmulatorAiRunSummary | null;
  emulator: { connected: boolean; gameTitle: string | null; frame: number | null } | null;
  possibleStuck: boolean;
  latestLoopWarning: string | null;
  events: EmulatorAiEventSummary[];
  supervision: {
    mode: SupervisionMode;
    lastReviewAt: number | null;
    lastInterventionAt: number | null;
    modelRequestsThisHour: number;
    interventionsThisHour: number;
    note: string | null;
  };
  suggestions: EmulatorAiSuggestion[];
  director: {
    enabled: boolean;
    /** True while the current run is one LYLA is stepping through. */
    directing: boolean;
    thinking: boolean;
    decisionsThisHour: number;
    lastDecision: EmulatorAiDirectorDecision | null;
    note: string | null;
    /** 'character_creation' while LYLA picks each creation menu in turn. */
    phase: 'character_creation' | null;
  };
  preferredMode: EmulatorRunMode;
  screenshotAt: string | null;
  updatedAt: number;
}


/** What LYLA stores for this plugin (config.plugins["emulator-ai"].settings). */
export type EmulatorAiSettings = Omit<EmulatorAiConfig, 'enabled'>;

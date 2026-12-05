import { useState } from 'react';
import type {
  EmulatorAiConfig,
  EmulatorAiSupervisionConfig,
  LlmProviderId,
  LylaConfig,
  VisionMode,
} from '@shared/types';
import { DEFAULT_MODELS, modelLooksInvalidForProvider } from '../../../config/llmDefaults';

export function SettingsModal({
  config,
  onClose,
  onSave,
}: {
  config: LylaConfig;
  onClose: () => void;
  onSave: (partial: Partial<LylaConfig>) => void;
}) {
  const [draft, setDraft] = useState(config);
  const emu = draft.plugins.emulatorAi;
  const setEmu = (patch: Partial<EmulatorAiConfig>) =>
    setDraft({ ...draft, plugins: { ...draft.plugins, emulatorAi: { ...emu, ...patch } } });
  const setSup = (patch: Partial<EmulatorAiSupervisionConfig>) =>
    setEmu({ supervision: { ...emu.supervision, ...patch } });
  const seconds = (ms: number) => Math.round(ms / 1000);

  function setProvider(provider: LlmProviderId) {
    const shouldReplace = modelLooksInvalidForProvider(provider, draft.llm.model);
    setDraft({
      ...draft,
      llm: {
        ...draft.llm,
        provider,
        model: shouldReplace ? DEFAULT_MODELS[provider] : draft.llm.model,
        baseUrl:
          provider === 'ollama' && !draft.llm.baseUrl
            ? 'http://127.0.0.1:11434/v1'
            : draft.llm.baseUrl,
      },
    });
  }

  return (
    <div className="settings-overlay" role="dialog" aria-modal>
      <div className="settings-card">
        <h2>Settings</h2>
        <div className="settings-grid">
          <div className="field">
            <label>Preferred name</label>
            <input
              value={draft.user.preferredName}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  user: { ...draft.user, preferredName: e.target.value },
                })
              }
            />
          </div>

          <div className="field">
            <label>LLM provider</label>
            <select
              value={draft.llm.provider}
              onChange={(e) => setProvider(e.target.value as LlmProviderId)}
            >
              <option value="mock">Mock (offline / no API key)</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic (Claude)</option>
              <option value="ollama">Ollama (local)</option>
            </select>
          </div>

          <div className="field">
            <label>Model</label>
            <input
              value={draft.llm.model}
              placeholder={DEFAULT_MODELS[draft.llm.provider]}
              onChange={(e) =>
                setDraft({ ...draft, llm: { ...draft.llm, model: e.target.value } })
              }
            />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              OpenAI default: gpt-4o-mini · Anthropic: claude-sonnet-4-20250514 · Ollama: llama3.2
            </span>
          </div>

          <div className="field">
            <label>API key</label>
            <input
              type="password"
              value={draft.llm.apiKey}
              onChange={(e) =>
                setDraft({ ...draft, llm: { ...draft.llm, apiKey: e.target.value } })
              }
              placeholder="Stored locally in your user data"
            />
          </div>

          <div className="field">
            <label>Base URL (optional / Ollama)</label>
            <input
              value={draft.llm.baseUrl}
              onChange={(e) =>
                setDraft({ ...draft, llm: { ...draft.llm, baseUrl: e.target.value } })
              }
              placeholder="http://127.0.0.1:11434/v1"
            />
          </div>

          <div className="field">
            <label>Humor ({draft.personality.humor})</label>
            <input
              type="range"
              min={0}
              max={100}
              value={draft.personality.humor}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  personality: { ...draft.personality, humor: Number(e.target.value) },
                })
              }
            />
          </div>

          <div className="field">
            <label>Sarcasm ({draft.personality.sarcasm})</label>
            <input
              type="range"
              min={0}
              max={100}
              value={draft.personality.sarcasm}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  personality: { ...draft.personality, sarcasm: Number(e.target.value) },
                })
              }
            />
          </div>

          <div className="field">
            <label>Verbosity ({draft.personality.verbosity})</label>
            <input
              type="range"
              min={0}
              max={100}
              value={draft.personality.verbosity}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  personality: { ...draft.personality, verbosity: Number(e.target.value) },
                })
              }
            />
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.personality.lylaMode}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    personality: { ...draft.personality, lylaMode: e.target.checked },
                  })
                }
              />{' '}
              LYLA Personality mode
            </label>
          </div>

          <h2 style={{ marginTop: '0.5rem' }}>Voice (ElevenLabs)</h2>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.voice.enabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    voice: {
                      ...draft.voice,
                      enabled: e.target.checked,
                      ttsProvider: e.target.checked ? 'elevenlabs' : draft.voice.ttsProvider,
                    },
                  })
                }
              />{' '}
              Speak replies aloud
            </label>
          </div>

          <div className="field">
            <label>TTS provider</label>
            <select
              value={draft.voice.ttsProvider}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  voice: {
                    ...draft.voice,
                    ttsProvider: e.target.value as typeof draft.voice.ttsProvider,
                    enabled: e.target.value === 'none' ? false : draft.voice.enabled || e.target.value === 'elevenlabs',
                  },
                })
              }
            >
              <option value="none">None</option>
              <option value="elevenlabs">ElevenLabs</option>
            </select>
          </div>

          <div className="field">
            <label>ElevenLabs API key</label>
            <input
              type="password"
              value={draft.voice.apiKey ?? ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  voice: { ...draft.voice, apiKey: e.target.value },
                })
              }
              placeholder="xi-... from elevenlabs.io"
            />
          </div>

          <div className="field">
            <label>Voice ID</label>
            <input
              value={draft.voice.voiceId}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  voice: { ...draft.voice, voiceId: e.target.value.trim() },
                })
              }
              placeholder="e.g. 21m00Tcm4TlvDq8ikWAM"
            />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              Open the voice in ElevenLabs → copy the ID from the URL or Voice ID field
            </span>
          </div>

          <div className="field">
            <label>Model</label>
            <select
              value={draft.voice.modelId || 'eleven_multilingual_v2'}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  voice: { ...draft.voice, modelId: e.target.value },
                })
              }
            >
              <option value="eleven_multilingual_v2">eleven_multilingual_v2</option>
              <option value="eleven_turbo_v2_5">eleven_turbo_v2_5</option>
              <option value="eleven_flash_v2_5">eleven_flash_v2_5</option>
              <option value="eleven_monolingual_v1">eleven_monolingual_v1</option>
            </select>
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.permissions.computerControl}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    permissions: {
                      ...draft.permissions,
                      computerControl: e.target.checked,
                    },
                  })
                }
              />{' '}
              Computer control
            </label>
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.permissions.webAccess}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    permissions: { ...draft.permissions, webAccess: e.target.checked },
                  })
                }
              />{' '}
              Web access
            </label>
          </div>

          <h2 style={{ marginTop: '0.5rem' }}>Vision</h2>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.vision.enabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    vision: { ...draft.vision, enabled: e.target.checked },
                  })
                }
              />{' '}
              Allow screen vision
            </label>
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.vision.paused}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    vision: { ...draft.vision, paused: e.target.checked },
                  })
                }
              />{' '}
              Pause vision
            </label>
          </div>

          <div className="field">
            <label>Vision mode</label>
            <select
              value={draft.vision.mode}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  vision: { ...draft.vision, mode: e.target.value as VisionMode },
                })
              }
            >
              <option value="on_demand">On demand (capture only when asked)</option>
              <option value="visual_context">Visual context (sample active app, no screenshots)</option>
              <option value="continuous">Continuous (reserved — not capturing yet)</option>
            </select>
          </div>

          <div className="field">
            <label>Vision model (optional)</label>
            <input
              value={draft.vision.model}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  vision: { ...draft.vision, model: e.target.value },
                })
              }
              placeholder="Uses the chat model. Ollama example: llava"
            />
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.vision.localOnly}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    vision: { ...draft.vision, localOnly: e.target.checked },
                  })
                }
              />{' '}
              Keep vision on this machine
            </label>
          </div>

          <h2 style={{ marginTop: '0.5rem' }}>Emulator AI</h2>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={emu.enabled}
                onChange={(e) => setEmu({ enabled: e.target.checked })}
              />{' '}
              Enable the Emulator AI plugin
            </label>
          </div>

          <div className="field">
            <label>API address (this machine only)</label>
            <input
              value={emu.baseUrl}
              onChange={(e) => setEmu({ baseUrl: e.target.value.trim() })}
              placeholder="http://127.0.0.1:8765"
            />
          </div>

          <div className="field">
            <label>Token</label>
            <input
              type="password"
              value={emu.token}
              onChange={(e) => setEmu({ token: e.target.value.trim() })}
              placeholder="[integration] token from Emulator AI"
            />
          </div>

          <div className="field">
            <label>Request timeout (s)</label>
            <input
              type="number"
              min={1}
              max={60}
              value={seconds(emu.requestTimeoutMs)}
              onChange={(e) => setEmu({ requestTimeoutMs: Math.max(1, Number(e.target.value) || 8) * 1000 })}
            />
          </div>

          <div className="field">
            <label>Status polling (s)</label>
            <input
              type="number"
              min={1}
              max={60}
              value={seconds(emu.pollIntervalMs)}
              onChange={(e) => setEmu({ pollIntervalMs: Math.max(1, Number(e.target.value) || 3) * 1000 })}
            />
          </div>

          <div className="field">
            <label>Default run mode</label>
            <select
              value={emu.defaultMode}
              onChange={(e) => setEmu({ defaultMode: e.target.value as EmulatorAiConfig['defaultMode'] })}
            >
              <option value="team">Team (Observer, Strategist, Coordinator, Executor)</option>
              <option value="agent">Agent (single agent)</option>
            </select>
          </div>

          <div className="field">
            <label>Spoken gameplay updates</label>
            <select
              value={emu.spokenUpdates}
              onChange={(e) => setEmu({ spokenUpdates: e.target.value as EmulatorAiConfig['spokenUpdates'] })}
            >
              <option value="off">Off</option>
              <option value="important">Important only (run start/end, stuck, hints)</option>
              <option value="all">All (also turn summaries, at most every 30s)</option>
            </select>
          </div>

          <div className="field">
            <label>Supervision</label>
            <select
              value={emu.supervision.mode}
              onChange={(e) => setSup({ mode: e.target.value as EmulatorAiSupervisionConfig['mode'] })}
            >
              <option value="passive">Passive · watch and report</option>
              <option value="advisory">Advisory · suggest hints for approval</option>
              <option value="autonomous">Autonomous · send strategic hints within limits</option>
            </select>
          </div>

          <div className="field">
            <label>Review every (s)</label>
            <input
              type="number"
              min={5}
              max={600}
              value={seconds(emu.supervision.intervalMs)}
              onChange={(e) => setSup({ intervalMs: Math.max(5, Number(e.target.value) || 20) * 1000 })}
            />
          </div>

          <div className="field">
            <label>Hint cooldown (s)</label>
            <input
              type="number"
              min={10}
              max={3600}
              value={seconds(emu.supervision.interventionCooldownMs)}
              onChange={(e) =>
                setSup({ interventionCooldownMs: Math.max(10, Number(e.target.value) || 120) * 1000 })
              }
            />
          </div>

          <div className="field">
            <label>Max hints per hour</label>
            <input
              type="number"
              min={0}
              max={60}
              value={emu.supervision.maxInterventionsPerHour}
              onChange={(e) => setSup({ maxInterventionsPerHour: Math.max(0, Number(e.target.value) || 0) })}
            />
          </div>

          <div className="field">
            <label>Max model requests per hour</label>
            <input
              type="number"
              min={0}
              max={600}
              value={emu.supervision.maxModelRequestsPerHour}
              onChange={(e) => setSup({ maxModelRequestsPerHour: Math.max(0, Number(e.target.value) || 0) })}
            />
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={emu.supervision.useVision}
                onChange={(e) => setSup({ useVision: e.target.checked })}
              />{' '}
              Read game screenshots with the vision model
            </label>
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={emu.supervision.allowCloudModels}
                onChange={(e) => setSup({ allowCloudModels: e.target.checked })}
              />{' '}
              Allow cloud models (OpenAI, Anthropic) to see screenshots and gameplay history
            </label>
          </div>
        </div>

        <div className="settings-actions">
          <button className="icon-btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="mode-btn active"
            type="button"
            onClick={() =>
              onSave({
                user: draft.user,
                llm: draft.llm,
                personality: draft.personality,
                permissions: draft.permissions,
                voice: draft.voice,
                vision: draft.vision,
                plugins: draft.plugins,
              })
            }
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

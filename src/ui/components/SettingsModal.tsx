import { useEffect, useState } from 'react';
import { useAvatarInfo } from '../hooks/useAvatarInfo';
import { companionToSave } from '../settingsSave';
import { FRAMING_LIMITS } from '@shared/avatar';
import type {
  CompanionConfig,
  LlmProviderId,
  LylaConfig,
  MemoryConfig,
  MemorySavePolicy,
  PluginInfo,
  VisionMode,
  VoiceConfig,
} from '@shared/types';
import type { LoadedPlugin } from '../plugins';
import { PluginsSection } from './PluginsSection';
import { StorageSection } from './StorageSection';
import { WatchSection } from './WatchSection';
import { UsageSection } from './UsageSection';
import { DEFAULT_MODELS, modelLooksInvalidForProvider } from '../../../config/llmDefaults';

export function SettingsModal({
  config,
  plugins,
  onPluginsChanged,
  onClose,
  onSave,
}: {
  config: LylaConfig;
  plugins: LoadedPlugin[];
  onPluginsChanged: (plugins: PluginInfo[]) => void;
  onClose: () => void;
  onSave: (partial: Partial<LylaConfig>) => void;
}) {
  const [draft, setDraft] = useState(config);
  // Kept as typed so commas and spaces survive while editing.
  const [allowText, setAllowText] = useState(config.companion.allowFullscreenApps.join(', '));
  const setMemory = (patch: Partial<MemoryConfig>) => setDraft({ ...draft, memory: { ...draft.memory, ...patch } });
  const setVoice = (patch: Partial<VoiceConfig>) => setDraft({ ...draft, voice: { ...draft.voice, ...patch } });
  // Camera sliders apply at once in every window, no Save needed.
  const setFraming = (
    patch: Partial<Pick<CompanionConfig, 'avatarOffsetX' | 'avatarOffsetY' | 'avatarZoom' | 'avatarWidth' | 'avatarHeight'>>,
  ) => {
    const companion = { ...draft.companion, ...patch };
    setDraft({ ...draft, companion });
    window.lyla?.setAvatarFraming({
      offsetX: companion.avatarOffsetX,
      offsetY: companion.avatarOffsetY,
      zoom: companion.avatarZoom,
      width: companion.avatarWidth,
      height: companion.avatarHeight,
    });
  };
  const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`;
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const avatarInfo = useAvatarInfo();
  const [avatarNote, setAvatarNote] = useState('');
  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((devices) => setMics(devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default')))
      .catch(() => setMics([]));
  }, []);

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

  // Esc or a click outside the card leaves like Cancel: changes are not saved.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="settings-overlay"
      role="dialog"
      aria-modal
      // mousedown, so a text selection dragged out of the card does not close it
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="settings-card">
        <h2>Settings</h2>
        <div className="settings-bubbles">
          <details className="settings-bubble">
            <summary>You and her brain</summary>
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
              OpenAI default: gpt-4o-mini · Anthropic: claude-opus-5-5 · Ollama: llama3.2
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
            </div>
          </details>
          <details className="settings-bubble">
            <summary>Personality</summary>
            <div className="settings-grid">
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
            <label>Proactivity ({draft.personality.proactivity})</label>
            <input
              type="range"
              min={0}
              max={100}
              value={draft.personality.proactivity}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  personality: { ...draft.personality, proactivity: Number(e.target.value) },
                })
              }
            />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              How often she speaks up on her own. 0 = never.
            </span>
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

          <div className="field">
            <label>Personality notes (optional)</label>
            <textarea
              rows={3}
              maxLength={1500}
              value={draft.personality.notes ?? ''}
              placeholder="Describe her in your own words: favorite things, quirks, how bold or cautious she is. Plugins like Emulator AI use this too."
              onChange={(e) =>
                setDraft({ ...draft, personality: { ...draft.personality, notes: e.target.value } })
              }
            />
          </div>

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Voice (ElevenLabs)</summary>
            <div className="settings-grid">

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
              <option value="eleven_v4">eleven_v4</option>
              <option value="eleven_v4_turbo">eleven_v4_turbo</option>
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

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Speech to text</summary>
            <div className="settings-grid">
          <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Press Alt+Space to talk, again to send, Esc to cancel.</span>

          <div className="field">
            <label>Provider</label>
            <select
              value={draft.voice.sttProvider}
              onChange={(e) => setVoice({ sttProvider: e.target.value as VoiceConfig['sttProvider'] })}
            >
              <option value="none">None</option>
              <option value="openai">OpenAI-compatible</option>
            </select>
          </div>

          <div className="field">
            <label>Server address</label>
            <input value={draft.voice.sttBaseUrl} onChange={(e) => setVoice({ sttBaseUrl: e.target.value.trim() })} />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              OpenAI by default. Point it at a Whisper server on your PC to keep audio local.
            </span>
          </div>

          <div className="field">
            <label>API key</label>
            <input type="password" value={draft.voice.sttApiKey} onChange={(e) => setVoice({ sttApiKey: e.target.value })} />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              Leave empty to use your OpenAI chat key (OpenAI's server only).
            </span>
          </div>

          <div className="field">
            <label>Model</label>
            <input value={draft.voice.sttModel} onChange={(e) => setVoice({ sttModel: e.target.value.trim() })} />
          </div>

          <div className="field">
            <label>Microphone</label>
            <select
              value={draft.voice.microphoneDeviceId ?? ''}
              onChange={(e) => setVoice({ microphoneDeviceId: e.target.value || null })}
            >
              <option value="">Default</option>
              {mics.map((mic, i) => (
                <option key={mic.deviceId} value={mic.deviceId}>
                  {mic.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.voice.alwaysListening}
                onChange={(e) => setVoice({ alwaysListening: e.target.checked })}
              />{' '}
              Hands-free listening
            </label>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              Talk without pressing anything; meant for a headset. {draft.voice.handsFreeHotkey} turns it on or off. Nothing is
              sent until it hears speech.
            </span>
          </div>

          <div className="field">
            <label>Sensitivity ({Math.round(draft.voice.sensitivity * 100)}%)</label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={draft.voice.sensitivity}
              onChange={(e) => setVoice({ sensitivity: Number(e.target.value) })}
            />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>Higher hears quieter speech, and more background noise.</span>
          </div>

            </div>
          </details>
          <WatchSection />

          <details className="settings-bubble">
            <summary>Vision</summary>
            <div className="settings-grid">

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

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.vision.keepCaptures}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    vision: { ...draft.vision, keepCaptures: e.target.checked },
                  })
                }
              />{' '}
              Save screenshots to disk (for debugging; the newest 50 from the last day are kept)
            </label>
          </div>

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Companion</summary>
            <div className="settings-grid">

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.showToolSteps}
                onChange={(e) => setDraft({ ...draft, showToolSteps: e.target.checked })}
              />{' '}
              Show tool steps in the chat
            </label>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              What each tool returned (searches, screen reads). The Activity panel lists them either way.
            </span>
          </div>

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.companion.overlay}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    companion: { ...draft.companion, overlay: e.target.checked },
                  })
                }
              />{' '}
              Show the overlay (drag her to any monitor)
            </label>
          </div>

          <div className="field">
            <label>Avatar</label>
            <select
              value={draft.companion.avatar}
              onChange={(e) =>
                setDraft({ ...draft, companion: { ...draft.companion, avatar: e.target.value as 'orb' | 'vrm' } })
              }
            >
              <option value="orb">Orb</option>
              <option value="vrm">3D character</option>
            </select>
            <button
              className="mode-btn"
              type="button"
              onClick={() =>
                void window.lyla?.chooseAvatar().then((result) => {
                  setAvatarNote(result.message);
                  if (result.ok) setDraft((d) => ({ ...d, companion: { ...d.companion, avatar: 'vrm' } }));
                })
              }
            >
              Choose .vrm file…
            </button>
            {(avatarNote || (draft.companion.avatar === 'vrm' && avatarInfo?.modelStamp === null)) && (
              <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
                {avatarNote || 'No model chosen yet; she stays the orb.'}
              </span>
            )}
          </div>

          {draft.companion.avatar === 'vrm' && (
            <div className="field">
              <label>Camera: up / down ({signed(draft.companion.avatarOffsetY)})</label>
              <input
                type="range"
                min={FRAMING_LIMITS.offsetY[0]}
                max={FRAMING_LIMITS.offsetY[1]}
                value={draft.companion.avatarOffsetY}
                onChange={(e) => setFraming({ avatarOffsetY: Number(e.target.value) })}
              />
              <label>Camera: left / right ({signed(draft.companion.avatarOffsetX)})</label>
              <input
                type="range"
                min={FRAMING_LIMITS.offsetX[0]}
                max={FRAMING_LIMITS.offsetX[1]}
                value={draft.companion.avatarOffsetX}
                onChange={(e) => setFraming({ avatarOffsetX: Number(e.target.value) })}
              />
              <label>Camera: zoom ({draft.companion.avatarZoom}%)</label>
              <input
                type="range"
                min={FRAMING_LIMITS.zoom[0]}
                max={FRAMING_LIMITS.zoom[1]}
                value={draft.companion.avatarZoom}
                onChange={(e) => setFraming({ avatarZoom: Number(e.target.value) })}
              />
              <label>Overlay size: width ({draft.companion.avatarWidth}px)</label>
              <input
                type="range"
                min={FRAMING_LIMITS.width[0]}
                max={FRAMING_LIMITS.width[1]}
                step={10}
                value={draft.companion.avatarWidth}
                onChange={(e) => setFraming({ avatarWidth: Number(e.target.value) })}
              />
              <label>Overlay size: height ({draft.companion.avatarHeight}px)</label>
              <input
                type="range"
                min={FRAMING_LIMITS.height[0]}
                max={FRAMING_LIMITS.height[1]}
                step={10}
                value={draft.companion.avatarHeight}
                onChange={(e) => setFraming({ avatarHeight: Number(e.target.value) })}
              />
              <button
                className="mode-btn"
                type="button"
                onClick={() =>
                  setFraming({ avatarOffsetX: 0, avatarOffsetY: 0, avatarZoom: 100, avatarWidth: 180, avatarHeight: 260 })
                }
              >
                Reset camera and size
              </button>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
                Moves her live in both windows and saves itself. Zoom out and slide down to see her whole body.
              </span>
            </div>
          )}

          <div className="field">
            <label>Apps that can be fullscreen without hiding LYLA</label>
            <input
              value={allowText}
              onChange={(e) => {
                setAllowText(e.target.value);
                setDraft({
                  ...draft,
                  companion: {
                    ...draft.companion,
                    allowFullscreenApps: e.target.value.split(',').map((app) => app.trim()).filter(Boolean),
                  },
                });
              }}
              placeholder="e.g. retroarch, Dolphin (names from Task Manager's Details tab)"
            />
          </div>

          <div className="field">
            <label>Local model for glances</label>
            <input
              value={draft.companion.localModel}
              onChange={(e) =>
                setDraft({ ...draft, companion: { ...draft.companion, localModel: e.target.value } })
              }
              placeholder="gemma4:12b"
            />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
              An Ollama model that can read images. Empty = she never speaks up on her own.
            </span>
          </div>

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Memory</summary>
            <div className="settings-grid">

          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={draft.memory.autoLearn}
                onChange={(e) => setMemory({ autoLearn: e.target.checked })}
              />{' '}
              Learn from our conversations (summaries and facts, made in the background)
            </label>
          </div>

          <div className="field">
            <label>When she learns something new</label>
            <select
              value={draft.memory.savePolicy}
              onChange={(e) => setMemory({ savePolicy: e.target.value as MemorySavePolicy })}
            >
              <option value="auto">Save it</option>
              <option value="ask-sensitive">Save it, but ask about sensitive things</option>
              <option value="ask">Always ask in the Brain panel</option>
            </select>
          </div>

          <div className="field">
            <label>Search memory by meaning</label>
            <select
              value={draft.memory.embeddings}
              onChange={(e) => setMemory({ embeddings: e.target.value as MemoryConfig['embeddings'] })}
            >
              <option value="ollama">On, with a local Ollama model</option>
              <option value="off">Off (keywords only)</option>
            </select>
          </div>

          {draft.memory.embeddings === 'ollama' && (
            <div className="field">
              <label>Ollama embedding model (run: ollama pull {draft.memory.embeddingModel || 'nomic-embed-text'})</label>
              <input
                value={draft.memory.embeddingModel}
                placeholder="nomic-embed-text"
                onChange={(e) => setMemory({ embeddingModel: e.target.value })}
              />
            </div>
          )}

          <div className="field">
            <label>Model for summaries and learning (blank uses the chat model)</label>
            <input
              value={draft.memory.backgroundModel}
              placeholder={draft.llm.model || 'same as chat model'}
              onChange={(e) => setMemory({ backgroundModel: e.target.value })}
            />
          </div>

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Plugins</summary>
            <div className="settings-grid">
          <PluginsSection
            plugins={plugins}
            settings={draft.plugins}
            onSettingsChange={(id, settings) =>
              setDraft({
                ...draft,
                plugins: {
                  ...draft.plugins,
                  [id]: { enabled: draft.plugins[id]?.enabled ?? false, settings: settings as Record<string, unknown> },
                },
              })
            }
            onPluginsChanged={onPluginsChanged}
          />

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Usage</summary>
            <div className="settings-grid">
          <UsageSection prices={draft.usage} onChange={(usage) => setDraft({ ...draft, usage })} />

            </div>
          </details>
          <details className="settings-bubble">
            <summary>Storage</summary>
            <div className="settings-grid">
          <StorageSection />
            </div>
          </details>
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
                memory: draft.memory,
                companion: companionToSave(draft.companion) as LylaConfig['companion'],
                usage: draft.usage,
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

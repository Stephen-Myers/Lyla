import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AssistantSnapshot,
  AssistantState,
  BrainSnapshot,
  LylaConfig,
  SystemTelemetry,
  UiMode,
} from '@shared/types';
import { Avatar as AvatarSwitch } from './components/Avatar';
import { TelemetryPanel } from './components/TelemetryPanel';
import { ActivityFeed } from './components/ActivityFeed';
import { ChatPanel } from './components/ChatPanel';
import { SettingsModal } from './components/SettingsModal';
import { BrainPanel } from './components/BrainPanel';
import { ConfirmBanner } from './components/ConfirmBanner';
import { VisionPanel } from './components/VisionPanel';
import { PluginBoundary, usePlugins } from './plugins';
import { useVoicePlayback } from './hooks/useVoicePlayback';
import { useAvatarInfo } from './hooks/useAvatarInfo';
import { useMicrophone } from './hooks/useMicrophone';
import { useHandsFree } from './hooks/useHandsFree';

// Each panel re-renders only when its own props change, not on every snapshot.
const Avatar = memo(AvatarSwitch);
const Telemetry = memo(TelemetryPanel);
const Vision = memo(VisionPanel);
const Activity = memo(ActivityFeed);
const Chat = memo(ChatPanel);

const emptySnapshot: AssistantSnapshot = {
  state: 'idle',
  messages: [],
  activities: [],
  telemetry: null,
  vision: null,
  activeTaskIds: [],
  listening: false,
  handsFree: null,
  online: true,
};

export function App() {
  const [config, setConfig] = useState<LylaConfig | null>(null);
  const [snapshot, setSnapshot] = useState<AssistantSnapshot>(emptySnapshot);
  const [state, setState] = useState<AssistantState>('idle');
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [brainOpen, setBrainOpen] = useState(false);
  const [brain, setBrain] = useState<BrainSnapshot | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; message: string } | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const { plugins, setPlugins, snapshots: pluginSnapshots } = usePlugins();
  const pluginPanels = plugins.filter((p) => p.info.active && p.parts?.Panel);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useVoicePlayback();
  const avatarInfo = useAvatarInfo();
  useMicrophone();
  useHandsFree(snapshot.handsFree);

  useEffect(() => {
    const api = window.lyla;
    if (!api) {
      setBootError(
        'LYLA bridge unavailable. You are probably in a browser tab — use the LYLA desktop window opened by `npm run dev`, not http://localhost:5173 in Chrome/Cursor Simple Browser.',
      );
      return;
    }

    void api.memory<BrainSnapshot>({ action: 'get' }).then(setBrain).catch(() => undefined);
    let unsubs = [
      api.onBrain(setBrain),
      api.onSnapshot((s) => {
        setSnapshot((prev) => {
          const messagesUnchanged =
            prev.messages.length === s.messages.length &&
            prev.messages.every(
              (m, i) =>
                m.id === s.messages[i]?.id &&
                m.content === s.messages[i]?.content &&
                m.status === s.messages[i]?.status,
            );
          return messagesUnchanged ? { ...s, messages: prev.messages } : s;
        });
        setState(s.state);
      }),
      api.onState((s) => setState(s)),
      api.onTelemetry((t) => setTelemetry(t)),
      api.onConfirm((payload) => setConfirm(payload)),
      api.onConfirmClosed((id) => setConfirm((current) => (current?.id === id ? null : current))),
    ];

    void (async () => {
      const [cfg, snap] = await Promise.all([api.getConfig(), api.getSnapshot()]);
      setConfig(cfg);
      if (snap) {
        setSnapshot(snap);
        setState(snap.state);
        setTelemetry((current) => current ?? snap.telemetry);
      }
    })();

    return () => unsubs.forEach((u) => u());
  }, []);

  const mode = config?.uiMode ?? 'desktop';

  const modeClass = useMemo(() => `app mode-${mode} state-${state}`, [mode, state]);

  const send = useCallback((text: string) => {
    if (!window.lyla || !text.trim()) return;
    void window.lyla.sendMessage(text.trim());
  }, []);

  async function changeMode(next: UiMode) {
    if (!window.lyla) return;
    const applied = await window.lyla.setUiMode(next);
    setConfig((c) => (c ? { ...c, uiMode: applied } : c));
  }

  async function saveSettings(partial: Partial<LylaConfig>) {
    if (!window.lyla) return;
    const next = await window.lyla.setConfig(partial);
    setConfig(next);
    setSettingsOpen(false);
  }

  if (bootError) {
    return (
      <div className="app">
        <div className="empty-hint">{bootError}</div>
      </div>
    );
  }

  return (
    <div className={modeClass}>
      <header className="topbar">
        <div className="brand">
          <h1>LYLA</h1>
          <span>
            {snapshot.vision?.looking
              ? 'visual perception · looking'
              : snapshot.vision?.indicator === 'VISION OFF'
                ? 'personal intelligence · vision off'
                : `personal intelligence · ${snapshot.vision?.indicator.toLowerCase() ?? 'vision off'}`}
          </span>
        </div>
        <div className="top-actions">
          {mode === 'minimal' ? (
            <button className="mode-btn" type="button" onClick={() => void changeMode('desktop')}>
              Exit minimal
            </button>
          ) : (
            <>
              <button className="mode-btn" type="button" onClick={() => void changeMode('minimal')}>
                Minimal
              </button>
              <button
                className="icon-btn"
                type="button"
                title={brain?.used.length ? `${brain.used.length} memories used for the last reply` : 'What LYLA remembers'}
                onClick={() => setBrainOpen(true)}
              >
                Brain
                {brain?.pending.length ? <span className="badge">{brain.pending.length}</span> : null}
              </button>
              <button
                className="icon-btn"
                type="button"
                onClick={() => {
                  // Reload first: voice commands can change settings (e.g. supervision mode).
                  void window.lyla
                    ?.getConfig()
                    .then(setConfig)
                    .finally(() => setSettingsOpen(true));
                }}
              >
                Settings
              </button>
            </>
          )}
        </div>
      </header>

      <div className="workspace">
        <aside className="panel side-left">
          <div className="panel-header">Presence</div>
          <div className="avatar-stage">
            <Avatar state={state} info={avatarInfo} width={180} height={240} />
            <div className="state-label">{state}</div>
            <div className="waveform" aria-hidden>
              <span /><span /><span /><span /><span />
            </div>
          </div>
          <div className="panel-header">Vision</div>
          <div className="panel-body">
            <Vision vision={snapshot.vision} />
          </div>
          <div className="panel-header">Telemetry</div>
          <div className="panel-body">
            <Telemetry telemetry={telemetry} />
          </div>
        </aside>

        <main className="panel chat-panel">
          <div className="panel-header">Conversation</div>
          <Chat
            messages={snapshot.messages}
            showToolSteps={config?.showToolSteps ?? false}
            onSend={send}
            inputRef={inputRef}
            disabled={!window.lyla}
          />
        </main>

        <aside className="panel side-right">
          <div className="panel-header">Activity</div>
          <div className={`panel-body${pluginPanels.length ? ' activity-compact' : ''}`}>
            <Activity activities={snapshot.activities} />
          </div>
          {pluginPanels.map(({ info, parts }) => {
            const Panel = parts!.Panel!;
            return (
              <div key={info.id} className="plugin-slot">
                <div className="panel-header">{info.name}</div>
                <div className="panel-body">
                  <PluginBoundary name={info.name}>
                    <Panel snapshot={pluginSnapshots[info.id] ?? null} />
                  </PluginBoundary>
                </div>
              </div>
            );
          })}
        </aside>
      </div>

      {brainOpen && <BrainPanel initial={brain} onClose={() => setBrainOpen(false)} />}

      {settingsOpen && config && (
        <SettingsModal
          config={config}
          plugins={plugins}
          onPluginsChanged={setPlugins}
          onClose={() => setSettingsOpen(false)}
          onSave={(partial) => void saveSettings(partial)}
        />
      )}

      {confirm && (
        <ConfirmBanner
          message={confirm.message}
          onAccept={() => {
            void window.lyla?.respondConfirm(confirm.id, true);
            setConfirm(null);
          }}
          onDecline={() => {
            void window.lyla?.respondConfirm(confirm.id, false);
            setConfirm(null);
          }}
        />
      )}
    </div>
  );
}

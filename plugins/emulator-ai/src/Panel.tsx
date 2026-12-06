import { useEffect, useRef, useState } from 'react';
import type { PluginActionResult, PluginRendererApi } from '../../../plugin-sdk';
import type { EmulatorAiSnapshot, EmulatorRunMode, SupervisionMode } from './types';

let rendererApi: PluginRendererApi | null = null;

/** Called once by activateRenderer with LYLA's bridge for this plugin. */
export function setRendererApi(api: PluginRendererApi): void {
  rendererApi = api;
}

const CONNECTION_LABEL: Record<EmulatorAiSnapshot['connection'], string> = {
  disabled: 'off',
  connecting: 'connecting…',
  connected: 'connected',
  disconnected: 'not reachable',
  unauthorized: 'token rejected',
  incompatible: 'incompatible',
};

function act(action: string, args?: unknown): Promise<PluginActionResult> {
  if (!rendererApi) return Promise.resolve({ ok: false, message: 'Bridge unavailable.' });
  return rendererApi.action(action, args);
}

/**
 * Emulator AI status, controls, screenshot, activity, and supervision.
 * Every button goes through the plugin's validated actions.
 */
export function EmulatorAiPanel({ snapshot }: { snapshot: EmulatorAiSnapshot | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<PluginActionResult | null>(null);
  const [profile, setProfile] = useState('');
  const [hint, setHint] = useState('');
  const [shot, setShot] = useState<{ src: string; at: string } | null>(null);
  const shotAt = useRef<string | null>(null);

  // Fetch the screenshot only when Emulator AI reports a new one.
  useEffect(() => {
    if (!snapshot?.screenshotAt || snapshot.screenshotAt === shotAt.current) return;
    shotAt.current = snapshot.screenshotAt;
    void act('getScreenshot').then((res) => {
      const data = res.data as { mimeType: string; base64: string; capturedAt: string } | undefined;
      if (res.ok && data && /^image\/(png|jpeg|webp|gif)$/.test(data.mimeType)) {
        setShot({ src: `data:${data.mimeType};base64,${data.base64}`, at: data.capturedAt });
      }
    });
  }, [snapshot?.screenshotAt]);

  useEffect(() => {
    if (!profile && snapshot?.profiles.length) setProfile(snapshot.profiles[0].gameCode);
  }, [snapshot?.profiles, profile]);

  if (!snapshot) return <div className="empty-hint">Emulator AI plugin loading…</div>;
  if (!snapshot.enabled) {
    return (
      <div className="empty-hint">
        Emulator AI is off. Turn it on in Settings → Emulator AI to let LYLA run and supervise your game-playing agents.
      </div>
    );
  }

  async function run(action: string, args?: unknown) {
    setBusy(action);
    try {
      const res = await act(action, args);
      setFeedback(res);
      return res;
    } finally {
      setBusy(null);
    }
  }

  const connected = snapshot.connection === 'connected';
  const runInfo = snapshot.run;
  const active = Boolean(runInfo?.active);
  const state = runInfo?.state ?? 'idle';
  const can = (feature: string) => {
    const v = snapshot.features[feature];
    return v === true || (typeof v === 'string' && v.length > 0);
  };
  const modes = (snapshot.modes.length ? snapshot.modes : ['agent', 'team']) as EmulatorRunMode[];

  return (
    <div className="emu-panel">
      <div className={`emu-conn emu-conn-${snapshot.connection}`}>
        <span className="emu-dot" aria-hidden />
        <div>
          <strong>Emulator AI · {CONNECTION_LABEL[snapshot.connection]}</strong>
          <div className="emu-sub">
            {connected
              ? `v${snapshot.applicationVersion ?? '?'} · API ${snapshot.apiVersion ?? '?'}`
              : (snapshot.connectionDetail ?? snapshot.baseUrl)}
          </div>
        </div>
        <button className="chip" type="button" disabled={busy != null} onClick={() => void run('reconnect')}>
          {connected ? 'Refresh' : 'Retry'}
        </button>
      </div>

      {connected && (
        <>
          <dl className="vision-dl">
            <dt>Run</dt>
            <dd>
              {active
                ? `${state.replace(/_/g, ' ')} · ${runInfo?.mode ?? '?'} · step ${runInfo?.currentStep ?? '?'}`
                : runInfo?.outcome
                  ? `idle · last: ${runInfo.outcome}`
                  : 'idle'}
            </dd>
            {runInfo?.goal && (
              <>
                <dt>Goal</dt>
                <dd>{runInfo.goal}</dd>
              </>
            )}
            {snapshot.emulator && (
              <>
                <dt>Game</dt>
                <dd>
                  {snapshot.emulator.gameTitle ?? '—'}
                  {!snapshot.emulator.connected && ' (emulator offline)'}
                </dd>
              </>
            )}
          </dl>

          {snapshot.possibleStuck && (
            <div className="emu-warn">Possible loop: {snapshot.latestLoopWarning ?? 'flagged by Emulator AI'}</div>
          )}

          {shot && (
            <figure className="emu-shot">
              <img src={shot.src} alt="Latest Emulator AI game screenshot" />
              <figcaption>{new Date(shot.at).toLocaleTimeString()}</figcaption>
            </figure>
          )}

          {!active && (
            <div className="emu-row">
              <select
                aria-label="Game profile"
                value={profile}
                onChange={(e) => setProfile(e.target.value)}
                disabled={!snapshot.profiles.length}
              >
                {snapshot.profiles.length ? (
                  snapshot.profiles.map((p) => (
                    <option key={p.gameCode} value={p.gameCode}>
                      {p.gameTitle || p.gameCode}
                    </option>
                  ))
                ) : (
                  <option value="">No saved profiles</option>
                )}
              </select>
              <select
                aria-label="Run mode"
                value={snapshot.preferredMode}
                onChange={(e) => void run('setMode', { mode: e.target.value })}
              >
                {modes.map((m) => (
                  <option key={m} value={m}>
                    {m === 'team' ? 'Team' : 'Agent'}
                  </option>
                ))}
              </select>
              <button
                className="mode-btn active"
                type="button"
                disabled={!profile || busy != null}
                onClick={() => void run('start', { profileCode: profile, mode: snapshot.preferredMode })}
              >
                Start
              </button>
            </div>
          )}

          {active && (
            <div className="emu-row">
              {can('run_pause_resume') &&
                (state === 'paused' || state === 'pausing' ? (
                  <button className="chip" type="button" disabled={busy != null} onClick={() => void run('resume')}>
                    Resume
                  </button>
                ) : (
                  <button className="chip" type="button" disabled={busy != null} onClick={() => void run('pause')}>
                    Pause
                  </button>
                ))}
              {state === 'pausing' && (
                <span className="emu-sub">Pausing: the turn in progress finishes first (up to ~20s).</span>
              )}
              {can('step_through') && runInfo?.stepThrough && (
                <button
                  className="chip"
                  type="button"
                  disabled={busy != null || state !== 'waiting_for_step'}
                  onClick={() => void run('step')}
                >
                  Step
                </button>
              )}
              <button className="icon-btn danger" type="button" disabled={busy != null} onClick={() => void run('stop')}>
                Stop
              </button>
            </div>
          )}

          {can('team_messages') && (
            <form
              className="emu-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!hint.trim()) return;
                void run('sendMessage', { message: hint }).then((res) => {
                  if (res.ok) setHint('');
                });
              }}
            >
              <input
                aria-label="Hint for the team"
                placeholder="Hint for the team…"
                value={hint}
                maxLength={2000}
                onChange={(e) => setHint(e.target.value)}
              />
              <button className="chip" type="submit" disabled={!hint.trim() || busy != null}>
                Send
              </button>
            </form>
          )}
        </>
      )}

      <div className="emu-director">
        <label className="emu-row">
          <input
            type="checkbox"
            checked={Boolean(snapshot.director?.enabled)}
            disabled={busy != null}
            onChange={(e) => {
              const enabled = e.target.checked;
              if (enabled && !window.confirm('Let LYLA make the in-game decisions and send them to the team on her own?')) {
                return;
              }
              void run('setDirector', { enabled });
            }}
          />
          <span>Director · LYLA is the player</span>
          {snapshot.director?.thinking && <span className="emu-sub">thinking…</span>}
        </label>
        {snapshot.director?.enabled && (
          <div className="emu-sub">
            {snapshot.director.directing
              ? `${
                  snapshot.director.phase === 'character_creation'
                    ? 'Character creation: picking each option step by step'
                    : 'Directing this run at key moments'
                } · ${snapshot.director.decisionsThisHour} decisions this hour`
              : 'Takes over the next run (turn by turn).'}
          </div>
        )}
        {snapshot.director?.lastDecision && (
          <div className="emu-decision">
            <div className="emu-sub">
              Step {snapshot.director.lastDecision.step ?? '?'} · {snapshot.director.lastDecision.reason}
            </div>
            {snapshot.director.lastDecision.direction && <div>“{snapshot.director.lastDecision.direction}”</div>}
            {snapshot.director.lastDecision.commentary && (
              <div className="emu-sub">{snapshot.director.lastDecision.commentary}</div>
            )}
          </div>
        )}
        {snapshot.director?.note && <div className="emu-warn">{snapshot.director.note}</div>}
      </div>

      <div className="emu-row">
        <label className="emu-sub" htmlFor="emu-supervision">
          Supervision
        </label>
        <select
          id="emu-supervision"
          value={snapshot.supervision.mode}
          onChange={(e) => {
            const mode = e.target.value as SupervisionMode;
            if (
              mode === 'autonomous' &&
              !window.confirm('Let LYLA send strategic hints to the Emulator AI team on its own, within your limits?')
            ) {
              return;
            }
            void run('setSupervision', { mode });
          }}
        >
          <option value="passive">Passive · watch and report</option>
          <option value="advisory">Advisory · suggest, you approve</option>
          <option value="autonomous">Autonomous · send hints</option>
        </select>
      </div>
      {snapshot.supervision.note && <div className="emu-sub">{snapshot.supervision.note}</div>}

      {snapshot.suggestions.map((s) => (
        <div key={s.id} className="emu-suggestion">
          <div>{s.message}</div>
          <div className="emu-sub">{s.reason}</div>
          <div className="emu-row">
            <button className="chip" type="button" disabled={busy != null} onClick={() => void run('approveSuggestion', { id: s.id })}>
              Send
            </button>
            <button className="chip" type="button" disabled={busy != null} onClick={() => void run('dismissSuggestion', { id: s.id })}>
              Dismiss
            </button>
          </div>
        </div>
      ))}

      {feedback && (
        <div className={`emu-feedback${feedback.ok ? '' : ' error'}`} role="status">
          {feedback.message}
        </div>
      )}

      {connected && snapshot.events.length > 0 && (
        <div className="emu-events" aria-label="Recent agent activity">
          {[...snapshot.events].reverse().slice(0, 12).map((e) => (
            <div key={e.id} className={`emu-event level-${e.level.toLowerCase()}`}>
              <span className="emu-event-type">{e.type}</span>
              <span>{e.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

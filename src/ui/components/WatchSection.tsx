import { useEffect, useRef, useState } from 'react';
import type { WatchDetails, WatchResult } from '@shared/types';

const SMALL = { fontSize: '0.75rem', color: 'var(--text-dim)' } as const;

function describe(watch: WatchDetails): string {
  if (watch.problem) return watch.problem;
  if (!watch.paired) return 'No watch is set up yet.';
  if (!watch.enabled) return 'Your watch is set up, but the connection is turned off.';
  return watch.connected ? 'Your watch is connected.' : "Your watch isn't connected now. It connects when its screen is on.";
}

/** Settings → Watch. Everything here acts at once; Save has nothing to do with it. */
export function WatchSection() {
  const [open, setOpen] = useState(false);
  const [watch, setWatch] = useState<WatchDetails | null>(null);
  const [wifiName, setWifiName] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<WatchResult | null>(null);
  const named = useRef(false);

  async function look() {
    const found = await window.lyla.getWatch();
    setWatch(found);
    // This PC's own Wi-Fi, exactly as it is spelled, unless something was typed already.
    if (!named.current && found.wifiName) setWifiName(found.wifiName);
  }

  useEffect(() => {
    if (!open || !window.lyla) return;
    void look();
    return window.lyla.onWatch((status) => setWatch((now) => (now ? { ...now, ...status } : now)));
  }, [open]);

  async function run(what: string, work: () => Promise<WatchResult | void>) {
    setBusy(what);
    setResult(null);
    try {
      setResult((await work()) ?? null);
      await look();
    } catch {
      setResult({ ok: false, message: 'That did not work.' });
    } finally {
      setBusy('');
    }
  }

  const setup = () =>
    run('Setting up the watch. This can take half a minute…', async () => {
      const done = await window.lyla.setupWatch({ wifiName, wifiPassword });
      if (done.ok) setWifiPassword('');
      return done;
    });

  const forget = () => {
    if (!window.confirm('Forget this watch? It can no longer connect until you set it up again.')) return;
    void run('Forgetting the watch…', () => window.lyla.forgetWatch());
  };

  return (
    <details className="settings-bubble" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Watch</summary>
      <div className="settings-grid">
        {!watch && <span style={SMALL}>Looking for your watch…</span>}
        {watch && (
          <>
            <span role="status">{busy || result?.message || describe(watch)}</span>
            {watch.missing.includes('stt') && (
              <span style={SMALL}>She can't hear the watch yet: set up Speech to text above.</span>
            )}
            {watch.missing.includes('voice') && (
              <span style={SMALL}>She will only write on the watch: for her voice, set up Voice (ElevenLabs) above.</span>
            )}
            {watch.paired && (
              <div className="field">
                <label>
                  <input
                    type="checkbox"
                    checked={watch.enabled}
                    disabled={!!busy}
                    onChange={(e) => {
                      const on = e.target.checked;
                      void run('One moment…', () => window.lyla.setWatchEnabled(on));
                    }}
                  />{' '}
                  Let my watch connect
                </label>
              </div>
            )}
            <span style={SMALL}>
              {watch.usb ? 'A watch is plugged in.' : 'To set up a watch, plug it into this PC with its USB cable.'} It needs a
              2.4 GHz Wi-Fi, the same network as this PC.
            </span>
            <div className="field">
              <label htmlFor="watch-wifi">Wi-Fi name</label>
              <input
                id="watch-wifi"
                value={wifiName}
                maxLength={32}
                onChange={(e) => {
                  named.current = true;
                  setWifiName(e.target.value);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="watch-wifi-password">Wi-Fi password</label>
              <input
                id="watch-wifi-password"
                type="password"
                autoComplete="off"
                value={wifiPassword}
                maxLength={63}
                onChange={(e) => setWifiPassword(e.target.value)}
              />
            </div>
            <span style={SMALL}>
              Type the password each time you set up: it goes onto the watch and isn't kept on this PC. Someone who finds a lost watch could read it from there.
            </span>
            <div className="field" style={{ flexDirection: 'row', gap: '0.5rem' }}>
              <button type="button" className="mode-btn" disabled={!!busy || !wifiName} onClick={() => void setup()}>
                {watch.paired ? 'Set up again' : 'Set up'}
              </button>
              <button type="button" className="mode-btn" disabled={!!busy} onClick={() => void look()}>
                Look again
              </button>
              {(watch.paired || watch.usb) && (
                <button type="button" className="mode-btn" disabled={!!busy} onClick={forget}>
                  Forget watch
                </button>
              )}
            </div>
            <span style={SMALL}>
              If Windows asks about the firewall, allow private networks only. If the watch can't connect, check that this Wi-Fi is
              set to Private in Windows.
            </span>
          </>
        )}
      </div>
    </details>
  );
}

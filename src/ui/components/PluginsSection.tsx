import { useState } from 'react';
import type { PluginConfigEntry, PluginInfo } from '@shared/types';
import { catalogEntry } from '../../../config/pluginCatalog';
import { PluginBoundary, type LoadedPlugin } from '../plugins';

function statusText(info: PluginInfo): string {
  if (info.error) return 'error';
  if (!info.installed) return 'not installed';
  if (!info.enabled) return `installed · v${info.version}`;
  return info.active ? `on · v${info.version}` : `starting · v${info.version}`;
}

/**
 * Settings → Plugins. Optional add-ons are listed here with an on/off switch
 * and a setup guide even before they are installed. LYLA never downloads
 * plugin code itself: the user downloads a zip and installs it from here.
 */
export function PluginsSection({
  plugins,
  settings,
  onSettingsChange,
  onPluginsChanged,
}: {
  plugins: LoadedPlugin[];
  settings: Record<string, PluginConfigEntry>;
  onSettingsChange: (id: string, settings: unknown) => void;
  onPluginsChanged: (plugins: PluginInfo[]) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(key: string, fn: () => Promise<{ ok: boolean; message: string; plugins: PluginInfo[] }>) {
    setBusy(key);
    try {
      const result = await fn();
      onPluginsChanged(result.plugins);
      setMessage(result.message ? { ok: result.ok, text: result.message } : null);
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  }

  async function toggle(info: PluginInfo, enabled: boolean) {
    setBusy(`toggle:${info.id}`);
    try {
      onPluginsChanged(await window.lyla.setPluginEnabled(info.id, enabled));
      setMessage(null);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="plugins-section">
      <h2 style={{ marginTop: '0.5rem' }}>Plugins</h2>
      <p className="plugin-intro">
        Optional add-ons. Each one is a separate download from the LYLA releases page, installed here from its .zip.
      </p>

      {plugins.map(({ info, parts, uiError }) => {
        const guide = catalogEntry(info.id);
        const Settings = parts?.SettingsSection;
        return (
          <div key={info.id} className={`plugin-card${info.enabled ? ' on' : ''}`}>
            <div className="plugin-head">
              <label className="plugin-toggle">
                <input
                  type="checkbox"
                  checked={info.enabled}
                  disabled={busy !== null}
                  onChange={(e) => void toggle(info, e.target.checked)}
                />{' '}
                Turn on {info.name}
              </label>
              <span className={`plugin-status${info.error ? ' error' : info.active ? ' active' : ''}`}>
                {statusText(info)}
              </span>
            </div>

            <p className="plugin-desc">{info.description}</p>
            {guide?.note && <p className="plugin-note">{guide.note}</p>}

            {info.enabled && !info.installed && (
              <p className="plugin-warn">
                {info.name} is turned on but not installed yet. Download its plugin zip and choose Install plugin…
              </p>
            )}
            {(info.error || uiError) && <p className="plugin-warn">{info.error ?? uiError}</p>}

            <div className="plugin-actions">
              <button
                type="button"
                className="mode-btn"
                disabled={busy !== null}
                onClick={() => void run('install', () => window.lyla.installPlugin())}
              >
                {info.installed ? 'Update from zip…' : 'Install plugin…'}
              </button>
              {info.installed && (
                <button
                  type="button"
                  className="mode-btn"
                  disabled={busy !== null}
                  onClick={() => void run(`remove:${info.id}`, () => window.lyla.uninstallPlugin(info.id))}
                >
                  Remove
                </button>
              )}
              {info.downloadUrl && (
                <a className="plugin-link" href={info.downloadUrl} target="_blank" rel="noreferrer">
                  Download page
                </a>
              )}
            </div>

            {guide && guide.setupGuide.length > 0 && (
              <details className="plugin-guide">
                <summary>How to set up {info.name}</summary>
                <ol>
                  {guide.setupGuide.map((step) => (
                    <li key={step.title}>
                      <strong>{step.title.replace(/^\d+\.\s*/, '')}</strong>
                      <p>{step.body}</p>
                      {step.code && <pre>{step.code}</pre>}
                    </li>
                  ))}
                </ol>
              </details>
            )}

            {info.enabled && info.installed && Settings && (
              <div className="plugin-settings">
                <PluginBoundary name={info.name}>
                  <Settings
                    settings={settings[info.id]?.settings ?? {}}
                    onChange={(next) => onSettingsChange(info.id, next)}
                  />
                </PluginBoundary>
              </div>
            )}
          </div>
        );
      })}

      {message && <p className={`plugin-message${message.ok ? '' : ' error'}`}>{message.text}</p>}
    </section>
  );
}

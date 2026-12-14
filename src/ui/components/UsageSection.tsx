import { useEffect, useState } from 'react';
import type { UsageConfig, UsageReport, UsageTotal } from '@shared/types';

const PURPOSE_LABELS: Record<string, string> = {
  chat: 'chat',
  memory: 'memory',
  remarks: 'remarks',
  plugins: 'plugins',
  vision: 'vision',
  speech_to_text: 'speech-to-text',
  voice: 'voice',
};

/** Dollars when priced, otherwise the raw amounts. */
export function formatUsage(t: UsageTotal): string {
  const counts = [
    t.inputTokens + t.outputTokens ? `${(t.inputTokens + t.outputTokens).toLocaleString()} tokens` : '',
    t.audioMs ? `${(t.audioMs / 60_000).toFixed(1)} min heard` : '',
    t.chars ? `${t.chars.toLocaleString()} chars spoken` : '',
  ].filter(Boolean);
  if (t.dollars == null) return counts.join(' · ') || 'nothing yet';
  return `$${t.dollars.toFixed(2)}${t.unpriced ? ' + unpriced use' : ''}`;
}

const PRICE_FIELDS: Array<[keyof UsageConfig, string]> = [
  ['inputPerMTok', '$ per million input tokens'],
  ['outputPerMTok', '$ per million output tokens'],
  ['sttPerMin', '$ per minute of speech-to-text'],
  ['voicePer1kChars', '$ per 1,000 voice characters'],
  ['dailyLimit', 'Daily limit ($)'],
];

/** Settings → Usage: what she has cost, priced with the user's own prices. */
export function UsageSection({ prices, onChange }: { prices: UsageConfig; onChange(next: UsageConfig): void }) {
  const [report, setReport] = useState<UsageReport | null>(null);

  useEffect(() => {
    let live = true;
    void window.lyla.getUsage().then((result) => {
      if (live) setReport(result);
    });
    return () => {
      live = false;
    };
  }, []);

  const s = report?.summary;
  return (
    <section className="storage-section">
      <h2 style={{ marginTop: '0.5rem' }}>Usage</h2>
      <p className="plugin-intro">
        Everything she sends to paid services. Prices start empty: copy them from your providers' pricing pages. Local
        models cost nothing and aren't counted.
      </p>
      {!s && <p className="plugin-desc">Adding up…</p>}
      {s && (
        <>
          <div className="storage-row">
            <span className="storage-label">Today</span>
            <span className="storage-size">{formatUsage(s.today)}</span>
          </div>
          {s.byPurpose.length > 0 && (
            <p className="plugin-desc">
              {s.byPurpose.map((p) => `${PURPOSE_LABELS[p.purpose] ?? p.purpose} ${formatUsage(p)}`).join(' · ')}
            </p>
          )}
          <div className="storage-row">
            <span className="storage-label">Last 7 days</span>
            <span className="storage-size">{formatUsage(s.week)}</span>
          </div>
          <div className="storage-row">
            <span className="storage-label">This month</span>
            <span className="storage-size">{formatUsage(s.month)}</span>
          </div>
        </>
      )}
      {PRICE_FIELDS.map(([key, label]) => (
        <div className="field" key={key}>
          <label>{label}</label>
          <input
            type="number"
            min={0}
            step="any"
            value={prices[key] ?? ''}
            onChange={(e) => {
              const n = e.target.value === '' ? null : Number(e.target.value);
              onChange({ ...prices, [key]: n != null && Number.isFinite(n) && n >= 0 ? n : null });
            }}
            placeholder="not set"
          />
        </div>
      ))}
      <span style={{ fontSize: '0.75rem', color: 'var(--text-dim)' }}>
        At the daily limit she stops speaking up on her own until midnight. Chatting with her still works.
      </span>
    </section>
  );
}

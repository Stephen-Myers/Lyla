import { useEffect, useState } from 'react';
import type { BrainSnapshot, CoreSection, MemoryEpisode, MemoryFact } from '@shared/types';

type Tab = 'used' | 'review' | 'core' | 'facts' | 'conversations';

const CORE_LABELS: Record<CoreSection, { title: string; hint: string }> = {
  about_you: { title: 'About you', hint: 'Who you are: name, work, where you live, what matters to you.' },
  relationship: { title: 'You and LYLA', hint: 'How you like her to talk to you, running jokes, history.' },
  goals: { title: 'Current goals', hint: 'What you are working toward right now.' },
};

function when(at: number | null): string {
  if (!at) return 'never';
  const days = Math.floor((Date.now() - at) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(at).toLocaleDateString();
}

function FactRow({
  fact,
  busy,
  onForget,
  onPin,
  onApprove,
  onReject,
}: {
  fact: MemoryFact;
  busy: boolean;
  onForget?: () => void;
  onPin?: () => void;
  onApprove?: () => void;
  onReject?: () => void;
}) {
  return (
    <div className={`brain-fact${fact.status === 'archived' ? ' archived' : ''}`}>
      <div className="brain-fact-text">
        {fact.coreSection && <span className="brain-tag">add to {CORE_LABELS[fact.coreSection].title}</span>}
        {fact.sensitive && <span className="brain-tag sensitive">sensitive</span>}
        {fact.pinned && <span className="brain-tag">pinned</span>}
        {fact.status === 'archived' && <span className="brain-tag">faded</span>}
        {fact.content}
        <div className="brain-fact-meta">
          {fact.source === 'user' ? 'you asked her to remember' : fact.source === 'imported' ? 'from the old memory file' : 'learned'}{' '}
          · {when(fact.createdAt)} · recalled {fact.recallCount}×
        </div>
      </div>
      <div className="brain-fact-actions">
        {onApprove && (
          <button type="button" className="mode-btn" disabled={busy} onClick={onApprove}>
            Keep
          </button>
        )}
        {onReject && (
          <button type="button" className="icon-btn" disabled={busy} onClick={onReject}>
            Discard
          </button>
        )}
        {onPin && (
          <button type="button" className="icon-btn" disabled={busy} onClick={onPin} title={fact.pinned ? 'Let it fade' : 'Never let it fade'}>
            {fact.pinned ? 'Unpin' : 'Pin'}
          </button>
        )}
        {onForget && (
          <button type="button" className="icon-btn danger" disabled={busy} onClick={onForget} title="Forget this">
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * What LYLA remembers: the facts behind her latest reply, learned facts
 * waiting for approval, the always-on core notes, everything she knows, and
 * past conversations.
 */
export function BrainPanel({ initial, onClose }: { initial: BrainSnapshot | null; onClose: () => void }) {
  const [brain, setBrain] = useState<BrainSnapshot | null>(initial);
  const [tab, setTab] = useState<Tab>(initial?.pending.length ? 'review' : 'used');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [showFaded, setShowFaded] = useState(false);
  const [facts, setFacts] = useState<MemoryFact[]>([]);
  const [episodes, setEpisodes] = useState<MemoryEpisode[]>([]);
  const [core, setCore] = useState<Record<CoreSection, string> | null>(initial?.core ?? null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    void window.lyla.memory<BrainSnapshot>({ action: 'get' }).then((b) => {
      setBrain(b);
      setCore((c) => c ?? b.core);
    });
    return window.lyla.onBrain(setBrain);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The fact list follows the search box.
  useEffect(() => {
    if (tab !== 'facts') return;
    const timer = setTimeout(() => {
      void window.lyla
        .memory<MemoryFact[]>({ action: 'search', query, includeArchived: showFaded })
        .then(setFacts);
    }, 200);
    return () => clearTimeout(timer);
  }, [tab, query, showFaded, brain?.stats.active, brain?.stats.archived]);

  useEffect(() => {
    if (tab === 'conversations') void window.lyla.memory<MemoryEpisode[]>({ action: 'episodes', limit: 50 }).then(setEpisodes);
  }, [tab, brain?.stats.episodes]);

  async function act(request: Parameters<typeof window.lyla.memory>[0]) {
    setBusy(true);
    try {
      const result = await window.lyla.memory<BrainSnapshot | { ok: boolean; path?: string }>(request);
      if (result && 'stats' in result) setBrain(result);
      if (request.action === 'export' && result && 'ok' in result && result.ok) setNote(`Saved to ${result.path}`);
      if (request.action === 'wipe' && result && 'core' in result) setCore(result.core);
    } finally {
      setBusy(false);
    }
  }

  const forget = (id: string) => void act({ action: 'forget', id });
  const pin = (fact: MemoryFact) => void act({ action: 'pin', id: fact.id, pinned: !fact.pinned });

  const tabs: Array<[Tab, string]> = [
    ['used', `In use (${brain?.used.length ?? 0})`],
    ['review', `Review (${brain?.pending.length ?? 0})`],
    ['core', 'Core'],
    ['facts', `All facts (${brain?.stats.active ?? 0})`],
    ['conversations', `Conversations (${brain?.stats.episodes ?? 0})`],
  ];

  return (
    <div
      className="settings-overlay"
      role="dialog"
      aria-modal
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="settings-card brain-card">
        <div className="brain-head">
          <h2>Brain</h2>
          <span className="brain-status">
            {brain?.learning ? 'learning…' : ''}
            {brain?.embeddings === 'unavailable' && ' meaning search unavailable (is Ollama running?)'}
          </span>
        </div>
        <div className="brain-tabs">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" className={`mode-btn${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        <div className="brain-body">
          {tab === 'used' &&
            (brain?.used.length ? (
              <>
                <p className="plugin-intro">What she had in mind for her latest reply. ✕ forgets it for good.</p>
                {brain.used.map((f) => (
                  <FactRow key={f.id} fact={f} busy={busy} onForget={() => forget(f.id)} onPin={() => pin(f)} />
                ))}
              </>
            ) : (
              <p className="plugin-desc">No memories were used for the latest reply.</p>
            ))}

          {tab === 'review' &&
            (brain?.pending.length ? (
              <>
                <p className="plugin-intro">Things she learned that wait for your OK. Discarded ones are not learned again.</p>
                {brain.pending.map((f) => (
                  <FactRow
                    key={f.id}
                    fact={f}
                    busy={busy}
                    onApprove={() => void act({ action: 'approve', id: f.id })}
                    onReject={() => void act({ action: 'reject', id: f.id })}
                  />
                ))}
              </>
            ) : (
              <p className="plugin-desc">Nothing to review.</p>
            ))}

          {tab === 'core' && core && (
            <>
              <p className="plugin-intro">Always in her mind. Keep these short; she may suggest additions in Review.</p>
              {(Object.keys(CORE_LABELS) as CoreSection[]).map((section) => (
                <div key={section} className="field">
                  <label>
                    {CORE_LABELS[section].title} — {CORE_LABELS[section].hint}
                  </label>
                  <textarea
                    rows={3}
                    value={core[section]}
                    onChange={(e) => setCore({ ...core, [section]: e.target.value })}
                    onBlur={() => {
                      if (core[section] !== brain?.core[section]) void act({ action: 'setCore', section, content: core[section] });
                    }}
                  />
                </div>
              ))}
            </>
          )}

          {tab === 'facts' && (
            <>
              <div className="brain-search">
                <input placeholder="Search memories…" value={query} onChange={(e) => setQuery(e.target.value)} />
                <label>
                  <input type="checkbox" checked={showFaded} onChange={(e) => setShowFaded(e.target.checked)} /> include faded
                </label>
              </div>
              {facts.length ? (
                facts.map((f) => <FactRow key={f.id} fact={f} busy={busy} onForget={() => forget(f.id)} onPin={() => pin(f)} />)
              ) : (
                <p className="plugin-desc">{query ? 'No memories match.' : 'No memories yet.'}</p>
              )}
            </>
          )}

          {tab === 'conversations' &&
            (episodes.length ? (
              episodes.map((e) => (
                <div key={e.id} className="brain-episode">
                  <div className="brain-fact-meta">
                    {new Date(e.endedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    {e.mood && ` · ${e.mood}`}
                    {e.topics.length > 0 && ` · ${e.topics.join(', ')}`}
                  </div>
                  <div>{e.summary}</div>
                  {e.openThreads.length > 0 && <div className="brain-fact-meta">Open: {e.openThreads.join('; ')}</div>}
                </div>
              ))
            ) : (
              <p className="plugin-desc">
                No conversations summarized yet. A conversation is summarized after 30 quiet minutes, or with Learn now.
              </p>
            ))}
        </div>

        {note && <p className="plugin-note">{note}</p>}
        <div className="settings-actions">
          <span className="brain-stats">
            {brain ? `${brain.stats.active} facts · ${brain.stats.archived} faded · ${brain.stats.messages} messages saved` : ''}
          </span>
          <button type="button" className="icon-btn" disabled={busy || brain?.learning} onClick={() => void act({ action: 'learnNow' })}>
            Learn now
          </button>
          <button type="button" className="icon-btn" disabled={busy} onClick={() => void act({ action: 'export' })}>
            Export…
          </button>
          <button type="button" className="icon-btn danger" disabled={busy} onClick={() => void act({ action: 'wipe' })}>
            Erase all…
          </button>
          <button type="button" className="mode-btn active" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

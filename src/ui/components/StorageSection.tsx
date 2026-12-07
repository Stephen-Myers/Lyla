import { useEffect, useState } from 'react';
import type { StorageUsage } from '@shared/types';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Settings → Storage: what LYLA keeps on disk, with a Clear button where it is safe. */
export function StorageSection() {
  const [usage, setUsage] = useState<StorageUsage[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void window.lyla.getStorage().then((result) => {
      if (live) setUsage(result);
    });
    return () => {
      live = false;
    };
  }, []);

  async function clear(id: string) {
    setBusy(id);
    try {
      setUsage(await window.lyla.clearStorage(id));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="storage-section">
      <h2 style={{ marginTop: '0.5rem' }}>Storage</h2>
      <p className="plugin-intro">
        Old logs and screenshots are removed on their own. Memory is only changed by asking LYLA to forget.
      </p>
      {!usage && <p className="plugin-desc">Measuring…</p>}
      {usage?.map((item) => (
        <div key={item.id} className="storage-row">
          <span className="storage-label">{item.label}</span>
          <span className="storage-size">
            {item.files} file{item.files === 1 ? '' : 's'} · {formatBytes(item.bytes)}
          </span>
          {item.clearable && (
            <button
              type="button"
              className="mode-btn"
              disabled={busy !== null || item.files === 0}
              onClick={() => void clear(item.id)}
            >
              Clear
            </button>
          )}
        </div>
      ))}
    </section>
  );
}

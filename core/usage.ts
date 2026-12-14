import type { LLMProvider, LlmUsage } from '../ai/llm/provider';
import type { VisionProvider } from '../vision/understand/provider';
import type { UsageConfig } from '../shared/types';

export type UsagePurpose = 'chat' | 'memory' | 'remarks' | 'plugins' | 'vision' | 'speech_to_text' | 'voice';

export interface UsageDelta {
  inputTokens?: number;
  outputTokens?: number;
  audioMs?: number;
  chars?: number;
}

/** One day's totals for one purpose. */
export interface UsageRow {
  day: string;
  purpose: UsagePurpose;
  inputTokens: number;
  outputTokens: number;
  audioMs: number;
  chars: number;
}

export interface UsageTotal {
  /** Dollars for the priced parts, or null when something was used and nothing of it has a price. */
  dollars: number | null;
  /** Some usage had no price, so dollars leaves it out. */
  unpriced: boolean;
  inputTokens: number;
  outputTokens: number;
  audioMs: number;
  chars: number;
}

export interface UsageSummary {
  today: UsageTotal;
  week: UsageTotal;
  month: UsageTotal;
  byPurpose: Array<UsageTotal & { purpose: UsagePurpose }>;
}

/** YYYY-MM-DD in local time. */
export function localDay(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parts(row: UsageDelta, prices: UsageConfig): Array<[amount: number, price: number | null]> {
  return [
    [(row.inputTokens ?? 0) / 1e6, prices.inputPerMTok],
    [(row.outputTokens ?? 0) / 1e6, prices.outputPerMTok],
    [(row.audioMs ?? 0) / 60_000, prices.sttPerMin],
    [(row.chars ?? 0) / 1000, prices.voicePer1kChars],
  ];
}

/** Dollars for a row's priced parts; null when it used something and none of that has a price. */
export function costOf(row: UsageDelta, prices: UsageConfig): number | null {
  const used = parts(row, prices).filter(([amount]) => amount > 0);
  const priced = used.filter(([, price]) => price != null);
  if (used.length && !priced.length) return null;
  return priced.reduce((sum, [amount, price]) => sum + amount * (price as number), 0);
}

function total(rows: UsageRow[], prices: UsageConfig): UsageTotal {
  const t: UsageTotal = { dollars: null, unpriced: false, inputTokens: 0, outputTokens: 0, audioMs: 0, chars: 0 };
  for (const r of rows) {
    t.inputTokens += r.inputTokens;
    t.outputTokens += r.outputTokens;
    t.audioMs += r.audioMs;
    t.chars += r.chars;
  }
  const used = parts(t, prices).filter(([amount]) => amount > 0);
  t.unpriced = used.some(([, price]) => price == null);
  t.dollars = costOf(t, prices);
  return t;
}

/** Today, the last 7 days (today included) and this calendar month. */
export function summarizeUsage(rows: UsageRow[], prices: UsageConfig, today: string): UsageSummary {
  const [y, m, d] = today.split('-').map(Number);
  const weekStart = localDay(new Date(y!, m! - 1, d! - 6).getTime());
  const todays = rows.filter((r) => r.day === today);
  const purposes = [...new Set(todays.map((r) => r.purpose))];
  return {
    today: total(todays, prices),
    week: total(rows.filter((r) => r.day >= weekStart && r.day <= today), prices),
    month: total(rows.filter((r) => r.day.slice(0, 7) === today.slice(0, 7) && r.day <= today), prices),
    byPurpose: purposes.map((purpose) => ({ purpose, ...total(todays.filter((r) => r.purpose === purpose), prices) })),
  };
}

type Record = (purpose: UsagePurpose, usage: LlmUsage) => void;

/** The same model connection, with every reported usage recorded under a purpose. */
export function meteredLlm(llm: LLMProvider, purpose: UsagePurpose, record: Record): LLMProvider {
  return Object.assign(Object.create(llm) as LLMProvider, {
    async *completeStream(request: Parameters<LLMProvider['completeStream']>[0]) {
      for await (const event of llm.completeStream(request)) {
        if (event.type === 'done' && event.usage) record(purpose, event.usage);
        yield event;
      }
    },
  });
}

/** The same vision provider, with every reported usage recorded under a purpose. */
export function meteredVision(vision: VisionProvider, purpose: UsagePurpose, record: Record): VisionProvider {
  return Object.assign(Object.create(vision) as VisionProvider, {
    async analyze(request: Parameters<VisionProvider['analyze']>[0]) {
      const result = await vision.analyze(request);
      if (result.usage) record(purpose, result.usage);
      return result;
    },
  });
}

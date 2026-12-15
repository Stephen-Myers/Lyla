import { linkSignals } from '../vision/understand/http';
import { parseJsonObject } from './consolidation';
import type { ProactiveTrigger } from './proactiveRules';

export interface DecideInput {
  trigger: ProactiveTrigger;
  image: { bytes: Uint8Array; mimeType: string } | null;
  localTime: string;
  userName: string;
  facts: string[];
  recentRemarks: Array<{ text: string; agoMin: number }>;
}

export interface Decision {
  speak: boolean;
  about: string;
}

/** A cold load of a 12B model takes about 45 s on this hardware; leave room. */
const LOCAL_TIMEOUT_MS = 120_000;

const DECISION_SCHEMA = {
  type: 'object',
  properties: { speak: { type: 'boolean' }, about: { type: 'string' } },
  required: ['speak', 'about'],
};

export function decidePrompt(input: DecideInput): string {
  const { trigger } = input;
  const lines = [
    "You decide whether LYLA, a desktop companion, should say something to the user right now, unprompted.",
    'Staying quiet is the normal answer. Speak only if a short remark would be welcome: interesting, helpful, or warm.',
    'Never speak about the same thing as a recent remark. Never speak just to say you noticed what app is open.',
    '',
    `What happened: ${trigger.detail || trigger.kind}`,
    trigger.app ? `App in front: ${trigger.app}` : '',
    trigger.title ? `Window title: ${trigger.title}` : '',
    input.image ? 'The attached image is the window in front right now.' : '',
    `Local time: ${input.localTime}`,
    input.userName ? `The user's name: ${input.userName}` : '',
    input.facts.length ? `Things LYLA remembers about the user:\n${input.facts.map((f) => `- ${f}`).join('\n')}` : '',
    input.recentRemarks.length
      ? `LYLA's recent remarks:\n${input.recentRemarks.map((r) => `- ${r.agoMin} min ago: ${r.text}`).join('\n')}`
      : 'LYLA has not said anything unprompted recently.',
    '',
    'Reply with JSON: {"speak": true or false, "about": "one plain line on what is worth saying and why, or empty"}.',
  ];
  return lines.filter((line) => line !== '').join('\n');
}

/** Ask the local Ollama model whether to speak. Throws when the model can't be reached or answers badly. */
export async function decideLocally(
  input: DecideInput,
  opts: { baseUrl: string; model: string; signal?: AbortSignal; fetch?: typeof fetch },
): Promise<Decision> {
  const base = opts.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  const message: { role: 'user'; content: string; images?: string[] } = { role: 'user', content: decidePrompt(input) };
  if (input.image) message.images = [Buffer.from(input.image.bytes).toString('base64')];
  const response = await (opts.fetch ?? fetch)(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: opts.model,
      // Thinking cost 10x the time and GPU, gave the same answers, and sometimes left no readable reply.
      think: false,
      stream: false,
      // Free the graphics memory soon after; the next glance pays a reload.
      keep_alive: '1m',
      format: DECISION_SCHEMA,
      options: { temperature: 0.4 },
      messages: [message],
    }),
    signal: linkSignals(opts.signal, LOCAL_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Local model error ${response.status}: ${(await response.text().catch(() => '')).slice(0, 200)}`);
  }
  const json = (await response.json()) as { message?: { content?: unknown } };
  const content = typeof json.message?.content === 'string' ? json.message.content : '';
  const parsed = parseJsonObject(content);
  if (!parsed || typeof parsed.speak !== 'boolean') {
    throw new Error(`Local model gave no usable decision: ${JSON.stringify(content.slice(0, 200))}`);
  }
  const about = typeof parsed.about === 'string' ? parsed.about.trim() : '';
  return parsed.speak && about ? { speak: true, about } : { speak: false, about: '' };
}

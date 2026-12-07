import type { LlmProviderId } from '../shared/types';

export const DEFAULT_MODELS: Record<LlmProviderId, string> = {
  mock: 'lyla-local',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-opus-5-5',
  ollama: 'llama3.2',
};

const PLACEHOLDER_MODELS = new Set([
  'lyla-local',
  '',
  'gpt-4o-mini / claude-sonnet / llama3.2',
]);

/**
 * Claude models Anthropic has retired. Requests for them fail, so a stored one
 * is replaced with the current default (claude-sonnet-4-20250514 was LYLA's old default).
 */
const RETIRED_ANTHROPIC_MODELS = new Set([
  'claude-sonnet-4-5-20250929',
  'claude-opus-4-1-20250805',
  'claude-sonnet-4-20250514',
  'claude-opus-4-20250514',
  'claude-3-haiku-20240307',
  'claude-3-7-sonnet-20250219',
  'claude-3-5-haiku-20241022',
  'claude-3-opus-20240229',
  'claude-3-5-sonnet-20241022',
  'claude-3-5-sonnet-20240620',
  'claude-3-sonnet-20240229',
  'claude-2.1',
  'claude-2.0',
]);

/** True when the stored model is clearly wrong for the selected provider. */
export function modelLooksInvalidForProvider(provider: LlmProviderId, model: string): boolean {
  const m = (model || '').trim();
  if (!m || PLACEHOLDER_MODELS.has(m)) return true;
  if (provider === 'openai' && (m === 'lyla-local' || m.startsWith('claude') || m.startsWith('llama'))) {
    return true;
  }
  if (
    provider === 'anthropic' &&
    (m === 'lyla-local' ||
      m.startsWith('gpt-') ||
      m.startsWith('o1') ||
      m.startsWith('llama') ||
      RETIRED_ANTHROPIC_MODELS.has(m))
  ) {
    return true;
  }
  if (provider === 'ollama' && (m === 'lyla-local' || m.startsWith('gpt-') || m.startsWith('claude'))) {
    return true;
  }
  if (provider === 'mock' && m !== 'lyla-local' && (m.startsWith('gpt-') || m.startsWith('claude'))) {
    return false; // allow custom even on mock
  }
  return false;
}

export function resolveModelForProvider(provider: LlmProviderId, model: string): string {
  if (modelLooksInvalidForProvider(provider, model)) {
    return DEFAULT_MODELS[provider];
  }
  return model.trim();
}

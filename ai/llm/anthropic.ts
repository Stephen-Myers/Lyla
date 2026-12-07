import type { LlmMessage } from './provider';

/**
 * Current Claude models always think before answering, and thinking counts
 * toward max_tokens. LYLA's shared 2048-token default would cut replies off,
 * so Anthropic requests never ask for less than this.
 */
export const ANTHROPIC_MIN_MAX_TOKENS = 16_000;

/** Models that can hand a declined request to a fallback model server-side. */
const SERVER_FALLBACK_MODELS = new Set([
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-opus-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
]);

/**
 * Headers and body fields shared by every Anthropic request LYLA makes.
 * No sampling parameters: current models reject `temperature`. On models that
 * support it, a request Claude declines on safety grounds is retried on a
 * fallback model inside the same call instead of failing.
 */
export function anthropicRequestBase(
  apiKey: string,
  model: string,
): { headers: Record<string, string>; body: Record<string, unknown> } {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  };
  const body: Record<string, unknown> = { model };
  if (SERVER_FALLBACK_MODELS.has(model)) {
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    body.fallbacks = 'default';
  }
  return { headers, body };
}

export type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

/** Tool results LYLA reports as failures start like this (see LylaAssistant.executeToolCall). */
const TOOL_ERROR = /^(Error|Permission denied):/;

/**
 * Convert LYLA's OpenAI-shaped history into Anthropic messages. Tool calls
 * become `tool_use` blocks on the assistant turn, and tool results become
 * `tool_result` blocks in the user turn that follows, so Claude sees what each
 * tool returned. Adjacent turns from the same role are merged.
 */
export function toAnthropicMessages(messages: LlmMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  const add = (role: AnthropicMessage['role'], block: AnthropicContentBlock) => {
    const last = out.at(-1);
    if (last?.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };

  for (const message of messages) {
    switch (message.role) {
      case 'system':
        break; // Sent as the top-level system prompt.
      case 'tool':
        add('user', {
          type: 'tool_result',
          tool_use_id: message.toolCallId || 'unknown',
          content: message.content || '(no output)',
          ...(TOOL_ERROR.test(message.content) ? { is_error: true } : {}),
        });
        break;
      case 'assistant':
        if (message.content.trim()) add('assistant', { type: 'text', text: message.content });
        for (const call of message.toolCalls ?? []) {
          add('assistant', {
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: parseToolInput(call.arguments),
          });
        }
        break;
      case 'user':
        if (message.content.trim()) add('user', { type: 'text', text: message.content });
        break;
    }
  }

  // The conversation must open with the user, and current models reject a
  // trailing assistant turn (prefill).
  while (out[0] && out[0].role !== 'user') out.shift();
  while (out.at(-1)?.role === 'assistant') out.pop();
  return out;
}

function parseToolInput(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}');
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export interface AnthropicSystemBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

/**
 * LYLA's system messages become system text blocks. The first one is the
 * stable prompt (personality, instructions); a cache breakpoint on it lets the
 * tool definitions and that prompt be read from cache on every later request,
 * while the per-turn block after it (memories, latest screen) may change.
 */
export function anthropicSystemBlocks(messages: LlmMessage[]): AnthropicSystemBlock[] {
  const blocks: AnthropicSystemBlock[] = messages
    .filter((m) => m.role === 'system' && m.content.trim())
    .map((m) => ({ type: 'text', text: m.content }));
  if (blocks[0]) blocks[0].cache_control = { type: 'ephemeral' };
  return blocks;
}

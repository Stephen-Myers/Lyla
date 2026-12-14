/**
 * OpenAI's own server, through /v1/responses. Reasoning models such as gpt-6-luna
 * refuse tools while they reason on /chat/completions; here they can do both.
 * Stateless (store: false): every request carries the whole conversation.
 */

import type { LlmConfig } from '../../shared/types';
import type { LLMProvider, LlmCompletionRequest, LlmMessage, LlmStreamEvent } from './provider';

/** Reasoning counts toward the cap, so LYLA's 2048 default would cut replies off. */
export const OPENAI_MIN_COMPLETION_TOKENS = 16_000;

type OutputItem = Record<string, unknown>;

/**
 * LYLA's history as Responses input. Within the current turn, a tool call carries
 * the response's raw output items (`replay`): OpenAI requires its reasoning items to
 * come back unchanged with the tool results, so they are sent as received.
 */
export function toResponsesInput(messages: LlmMessage[]): OutputItem[] {
  const lastUser = messages.map((m) => m.role).lastIndexOf('user');
  const input: OutputItem[] = [];
  messages.forEach((m, index) => {
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.toolCallId || 'unknown', output: m.content || '' });
      return;
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      const replay = m.toolCalls[0].replay as OutputItem[] | undefined;
      const answered = new Set(m.toolCalls.map((call) => call.id));
      // Only when every call in it still has its result here; older turns are rebuilt plainly.
      if (index > lastUser && replay?.every((item) => item.type !== 'function_call' || answered.has(String(item.call_id)))) {
        input.push(...replay);
        return;
      }
      if (m.content.trim()) input.push({ role: 'assistant', content: m.content });
      for (const call of m.toolCalls) {
        input.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments || '{}' });
      }
      return;
    }
    if (m.content) input.push({ role: m.role, content: m.content });
  });
  return input;
}

export class OpenAiResponsesProvider implements LLMProvider {
  readonly id = 'openai';

  constructor(private config: LlmConfig) {}

  async *completeStream(request: LlmCompletionRequest): AsyncGenerator<LlmStreamEvent> {
    const base = (this.config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    // No temperature: reasoning models accept only their default.
    const body: Record<string, unknown> = {
      model: this.config.model || 'gpt-4o-mini',
      input: toResponsesInput(request.messages),
      max_output_tokens: Math.max(this.config.maxTokens || 0, OPENAI_MIN_COMPLETION_TOKENS),
      stream: true,
      store: false,
    };
    if (request.tools?.length) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: false,
      }));
      body.tool_choice = 'auto';
    }

    let response: Response;
    try {
      response = await fetch(`${base}/responses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch (error) {
      yield { type: 'error', error: `LLM request failed: ${error instanceof Error ? error.message : String(error)}` };
      return;
    }
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '');
      yield { type: 'error', error: `LLM error ${response.status}: ${text || response.statusText}` };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let wroteText = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        let event: Record<string, any>;
        try {
          event = JSON.parse(line.slice(5).trim());
        } catch {
          continue; // ignore malformed chunks
        }
        switch (event.type) {
          case 'response.output_text.delta':
            if (event.delta) {
              wroteText = true;
              yield { type: 'token', token: String(event.delta) };
            }
            break;
          case 'response.completed': {
            const output = (event.response?.output ?? []) as OutputItem[];
            const calls = output.filter((item) => item.type === 'function_call');
            for (const [n, item] of calls.entries()) {
              yield {
                type: 'tool_call',
                toolCall: {
                  id: String(item.call_id),
                  name: String(item.name),
                  arguments: String(item.arguments || '{}'),
                  ...(n === 0 ? { replay: output } : {}),
                },
              };
            }
            yield { type: 'done', ...usageOf(event.response) };
            return;
          }
          case 'response.incomplete':
            // Cut off (usually the token cap): keep what was written, drop half-made tool calls.
            if (wroteText) yield { type: 'done', ...usageOf(event.response) };
            else yield { type: 'error', error: `The reply was cut off (${event.response?.incomplete_details?.reason ?? 'incomplete'}).` };
            return;
          case 'response.failed':
            yield { type: 'error', error: String(event.response?.error?.message ?? 'OpenAI could not finish the reply.') };
            return;
          case 'error':
            yield { type: 'error', error: String(event.message ?? 'OpenAI stream error.') };
            return;
        }
      }
    }
    yield { type: 'done' };
  }
}

/** Billed tokens from a finished response, when present. */
function usageOf(response: { usage?: { input_tokens?: number; output_tokens?: number } } | undefined) {
  const u = response?.usage;
  return u ? { usage: { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 } } : {};
}

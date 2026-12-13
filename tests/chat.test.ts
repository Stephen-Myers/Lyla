import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../shared/types';
import { messagesToShow } from '../src/ui/chatMessages';
import { mergeConfig } from '../config/defaults';

const msg = (m: Partial<ChatMessage>): ChatMessage =>
  ({ id: Math.random().toString(), role: 'assistant', content: '', timestamp: 0, status: 'complete', ...m }) as ChatMessage;

describe('chat tool steps', () => {
  const messages = [
    msg({ role: 'system', content: 'sys' }),
    msg({ role: 'user', content: 'search for it' }),
    msg({ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'web_search', arguments: '{}' }] }),
    msg({ role: 'tool', content: 'Opened web search', toolName: 'web_search' }),
    msg({ role: 'assistant', content: 'Here you go.' }),
    msg({ role: 'assistant', content: '', status: 'streaming' }),
  ];

  it('hides tool steps and empty bubbles unless asked to show tool steps', () => {
    expect(messagesToShow(messages, false).map((m) => m.content)).toEqual(['search for it', 'Here you go.', '']);
    expect(messagesToShow(messages, true).map((m) => m.content)).toEqual([
      'search for it',
      'Opened web search',
      'Here you go.',
      '',
    ]);
  });

  it('is off by default', () => {
    expect(mergeConfig({}).showToolSteps).toBe(false);
    expect(mergeConfig({ showToolSteps: true }).showToolSteps).toBe(true);
  });
});

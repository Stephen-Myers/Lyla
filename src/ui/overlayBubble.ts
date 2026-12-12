import type { ChatMessage } from '@shared/types';

/** The newest assistant reply the overlay hasn't been told to ignore, if it's worth showing. */
export function bubbleMessage(messages: ChatMessage[], ignore: Set<string>): ChatMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'assistant') continue;
    if (ignore.has(m.id) || !m.content.trim() || m.status === 'error' || m.status === 'cancelled') return null;
    return m;
  }
  return null;
}

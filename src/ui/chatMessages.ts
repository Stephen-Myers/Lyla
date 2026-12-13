import type { ChatMessage } from '@shared/types';

/** What the chat lists: her tool steps only when asked; a finished empty bubble (the step that called a tool) never. */
export function messagesToShow(messages: ChatMessage[], showToolSteps: boolean): ChatMessage[] {
  return messages.filter((m) => {
    if (m.role === 'system') return false;
    if (m.role === 'tool') return showToolSteps;
    return !(m.role === 'assistant' && !m.content.trim() && m.status !== 'streaming');
  });
}

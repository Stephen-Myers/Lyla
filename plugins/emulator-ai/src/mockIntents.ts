import type { LlmToolCall, MockIntentRouter } from '../../../plugin-sdk';

/**
 * Lets Lyla's offline mock brain understand common Emulator AI requests, so
 * the plugin can be used and tested without a real model. Real models pick
 * the same tools from their descriptions.
 */
export const emulatorAiMockRouter: MockIntentRouter = (raw, available) => {
  const text = raw.trim().replace(/[.!?]+$/, '');
  const lower = text.toLowerCase();
  const call = (name: string, args: Record<string, unknown> = {}): LlmToolCall | null =>
    available.has(name) ? { id: `mock_${name}`, name, arguments: JSON.stringify(args) } : null;

  const tell = text.match(
    /^(?:please\s+)?(?:tell|ask|instruct|remind|let)\s+(?:the\s+)?(?:team|agents?|emulator ai|game ai|ai)\s+(?:to\s+|that\s+|know\s+(?:that\s+)?)?(.+)$/i,
  );
  if (tell) return call('emulator_ai_send_message', { message: sentence(tell[1]) });

  if (/\b(send|approve)\s+(that|the|this)\s+(hint|suggestion)\b/.test(lower)) {
    return call('emulator_ai_review_suggestion', { decision: 'approve' });
  }
  if (/\b(dismiss|ignore|drop)\s+(that|the|this)\s+(hint|suggestion)\b/.test(lower)) {
    return call('emulator_ai_review_suggestion', { decision: 'dismiss' });
  }

  if (/\b(you (?:play|take over|be the player|make the (?:calls|choices|decisions))|let (?:lyla|you) (?:play|direct|take over)|take (?:over|control) of the game|director mode on|turn on director)\b/.test(lower)) {
    return call('emulator_ai_set_director', { enabled: true });
  }
  if (/\b(director mode off|turn off director|stop directing|let the team (?:play|decide))\b/.test(lower)) {
    return call('emulator_ai_set_director', { enabled: false });
  }

  const supervision = lower.match(/\b(passive|advisory|autonomous)\s+(?:supervision|supervisor|mode)\b/);
  if (supervision) return call('emulator_ai_set_supervision', { mode: supervision[1] });

  const mode = lower.match(/\b(?:use|switch to|set|select|go with|try)\s+(?:the\s+)?(team|agent|single[- ]agent|multi[- ]agent)\s+mode\b/);
  if (mode) {
    const value = /team|multi/.test(mode[1]) ? 'team' : 'agent';
    return call('emulator_ai_set_mode', { mode: value });
  }

  const play = text.match(/^(?:start|begin|go|let'?s)?\s*(?:playing|play)\s+(.+?)(?:\s+in\s+(team|agent)\s+mode)?$/i);
  if (play && !/^(it|again|the game ai)$/i.test(play[1])) {
    const args: Record<string, unknown> = { game: play[1].replace(/^the\s+/i, '') };
    if (play[2]) args.mode = play[2].toLowerCase();
    return call('emulator_ai_start_run', args);
  }

  const gameNoun = '(?:game|run|emulator(?: ai)?|game ai|the ai|playing|gameplay)';
  if (new RegExp(`\\bpause\\s+(?:the\\s+)?${gameNoun}`).test(lower)) {
    return call('emulator_ai_run_control', { action: 'pause' });
  }
  if (
    /\b(?:continue|resume|keep)\s+(?:playing|the\s+(?:game|run|emulator(?: ai)?|game ai))\b/.test(lower) ||
    /\bunpause\b/.test(lower)
  ) {
    return call('emulator_ai_run_control', { action: 'continue' });
  }
  if (new RegExp(`\\bstop\\s+(?:the\\s+)?${gameNoun}`).test(lower)) {
    return call('emulator_ai_run_control', { action: 'stop' });
  }
  if (/\b(next step|one step|step once|release (?:a|one|the next) step|advance one (?:step|turn))\b/.test(lower)) {
    return call('emulator_ai_run_control', { action: 'step' });
  }

  if (/\b(why|is)\b.*\b(stuck|looping|not progressing|in a loop)\b/.test(lower)) {
    return call('emulator_ai_diagnose');
  }
  if (/\b(describe|what'?s happening|what is happening|what do you see)\b.*\b(game|screen)\b/.test(lower)) {
    return call('emulator_ai_describe_game');
  }
  if (/\b(previous|past|last|earlier)\s+(runs?|sessions?|games?)\b|\brun history\b/.test(lower)) {
    return call('emulator_ai_history');
  }
  if (/\b(game profiles?|which games|what games)\b/.test(lower)) {
    return call('emulator_ai_list_profiles');
  }
  if (
    /\bwhat (?:are|is) the (?:agents?|team|game ai|emulator ai|ai) doing\b/.test(lower) ||
    /\bwhat progress\b|\bhow(?:'s| is) the (?:game|run) going\b|\bgame (?:ai )?status\b|\bemulator (?:ai )?status\b/.test(lower)
  ) {
    return call('emulator_ai_status');
  }
  return null;
};

function sentence(text: string): string {
  const t = text.trim();
  if (!t) return t;
  return `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
}

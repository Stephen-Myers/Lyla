import type { VoiceConfig } from './types';

/** An ElevenLabs audio tag such as [laughs] or [long pause]: words in brackets, not a link or a footnote. */
const TAG = /\s*\[[a-z][a-z ,'-]{0,40}\](?!\()/gi;

/** ElevenLabs v4 models read [tags] as delivery directions instead of words. */
export function supportsVoiceTags(voice: VoiceConfig): boolean {
  return voice.enabled && voice.ttsProvider === 'elevenlabs' && /^eleven_v4/.test(voice.modelId ?? '');
}

/** The text without audio tags, for the chat window, memory, and voices that would read them out. */
export function stripVoiceTags(text: string): string {
  return text.replace(TAG, '').replace(/^\s+/, '').replace(/ {2,}/g, ' ');
}

/** Told to her only when her voice understands tags. */
export const VOICE_TAG_GUIDE = [
  'Your voice understands ElevenLabs audio tags: short directions in square brackets placed right before the words they affect,',
  'such as [laughs], [sighs], [whispers], [excited], [sarcastic], [pause] or [long pause].',
  'They are never read aloud or shown to the user. Use one only where it fits the moment, at most one or two per reply, and none in serious moments.',
].join(' ');

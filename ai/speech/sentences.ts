/** Cuts a streamed reply into sentences, so speech can start before the reply ends. */

import { textForSpeech } from './providers';
import { stripVoiceTags } from '../../shared/voiceTags';

/** Shorter pieces ("Sure!") wait and join the next sentence, so clips aren't choppy. */
export const MIN_PIECE_CHARS = 12;

const BOUNDARY = /[.!?…]+["')\]]*\s+|\n+/g;
const fenceCount = (text: string) => text.split('```').length - 1;
/** ElevenLabs refuses a piece that is empty once tags and emojis are removed. */
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(stripVoiceTags(text));

export class SentenceSplitter {
  private pending = '';
  /** Where the next boundary search starts: past pieces held back as too short or inside code. */
  private offset = 0;

  push(token: string): string[] {
    this.pending += token;
    const out: string[] = [];
    const boundary = new RegExp(BOUNDARY.source, 'g');
    boundary.lastIndex = this.offset;
    let match: RegExpExecArray | null;
    while ((match = boundary.exec(this.pending))) {
      const end = match.index + match[0].length;
      const candidate = this.pending.slice(0, end);
      if (fenceCount(candidate) % 2 === 0) {
        const spoken = textForSpeech(candidate);
        if (!spoken || (hasWords(spoken) && spoken.length >= MIN_PIECE_CHARS)) {
          if (spoken) out.push(spoken);
          this.pending = this.pending.slice(end);
          boundary.lastIndex = 0;
          this.offset = 0;
          continue;
        }
      }
      this.offset = end;
    }
    return out;
  }

  flush(): string[] {
    let rest = this.pending;
    // An unclosed code block is never read aloud.
    if (fenceCount(rest) % 2) rest = rest.slice(0, rest.lastIndexOf('```'));
    this.pending = '';
    this.offset = 0;
    const spoken = textForSpeech(rest);
    return hasWords(spoken) ? [spoken] : [];
  }
}

/** A whole text (a plugin announcement) cut into pieces the same way. */
export function splitForSpeech(text: string): string[] {
  const splitter = new SentenceSplitter();
  return [...splitter.push(text), ...splitter.flush()];
}

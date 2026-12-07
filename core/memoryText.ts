import { createHash } from 'node:crypto';

/** Words too common to pick out a memory on their own. */
export const FILLER_WORDS = new Set([
  'a', 'an', 'the', 'i', 'me', 'my', 'mine', 'you', 'your', 'we', 'our', 'it', 'its', 'this', 'that',
  'these', 'those', 'to', 'of', 'and', 'or', 'in', 'on', 'at', 'for', 'with', 'about', 'from', 'is',
  'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did', 'what', 'all', 'everything', 'anything',
  'something', 'memory', 'memories', 'stuff', 'thing', 'things', 'related', 'info', 'information',
  'has', 'have', 'had', 'he', 'she', 'they', 'them', 'his', 'her', 'their', 'user', 'users', 'not',
  'so', 'as', 'by', 'if', 'but', 'can', 'will', 'would', 'should', 'could', 'just', 'like', 'really',
  'very', 'there', 'here', 'when', 'how', 'why', 'who', 'which', 'some', 'any', 'no', 'yes', 'ok',
]);

export function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [])
    .map((w) => w.replace(/'s$/, '').replace(/'/g, ''))
    .filter(Boolean);
}

/** The words that say what a text is about. */
export function keyWords(text: string): string[] {
  return [...new Set(wordsOf(text).filter((w) => !FILLER_WORDS.has(w) && w.length > 1))];
}

/**
 * A fingerprint of what a fact says, ignoring order, case, and filler words.
 * Forgotten facts leave only this behind, so they are not learned again.
 */
export function fingerprint(text: string): string {
  return createHash('sha256').update(keyWords(text).sort().join(' ')).digest('hex').slice(0, 32);
}

/** How alike two texts are by their key words, from 0 to 1. */
export function wordOverlap(a: string, b: string): number {
  const wa = new Set(keyWords(a));
  const wb = new Set(keyWords(b));
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / (wa.size + wb.size - shared);
}

/** A rough token count: about four characters per token for English. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * A full-text query that matches any key word. Each word is quoted, so
 * nothing the user typed is read as FTS syntax.
 */
export function ftsQuery(text: string): string | null {
  const words = keyWords(text).slice(0, 24);
  return words.length ? words.map((w) => `"${w.replace(/"/g, '')}"`).join(' OR ') : null;
}

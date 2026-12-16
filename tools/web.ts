import { parseWebUrl } from './launch';

/** `fetch`, injected so tests never touch the network. */
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
export const MAX_PAGE_CHARS = 8000;
// Honest about what she is: wikis such as wiki.warframe.com refuse a fetch that claims to be Chrome but allow this.
const USER_AGENT = 'LYLA/0.1 (desktop assistant)';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

const plain = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

/** Results from DuckDuckGo's plain-HTML page; ads and anything without a real address are left out. */
export function parseSearchResults(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  for (const chunk of html.split('class="result__a"').slice(1)) {
    const link = chunk.match(/href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const href = decodeEntities(link[1]!);
    // Links go through a redirect that carries the real address in `uddg`.
    const target = href.includes('uddg=') ? new URL(href, 'https://duckduckgo.com').searchParams.get('uddg') : href;
    const url = target ? parseWebUrl(target) : null;
    if (!url || url.hostname.endsWith('duckduckgo.com')) continue;
    const snippet = chunk.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/);
    results.push({ title: plain(link[2]!), url: url.href, snippet: snippet ? plain(snippet[1]!) : '' });
  }
  return results;
}

/** A page's readable text: no scripts, styles, menus or markup. */
export function pageText(html: string): { title: string; text: string } {
  const title = plain(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  const body = html
    .replace(/<(head|script|style|noscript|svg|nav|header|footer|form|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?(p|div|br|li|h[1-6]|tr|section|article)\b[^>]*>/gi, '\n')
    // Inline tags sit inside words and sentences: "<b>first</b>." reads "first.".
    .replace(/<\/?(a|b|i|u|em|strong|span|code|small|sup|sub|mark|abbr)\b[^>]*>/gi, '');
  const text = decodeEntities(body.replace(/<[^>]*>/g, ' '))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { title, text };
}

/**
 * Addresses on this PC or the home network. A page could ask her to "read" the router's admin page.
 * shortcut: checks the written host only, not what a name resolves to; resolve and check if pages start using that.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan')) return true;
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return host.includes(':');
  const ip = host.split('.').map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = ip as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

async function get(fetcher: Fetcher, url: string, accept: string): Promise<{ body: string; type: string; finalUrl: string }> {
  const res = await fetcher(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Language': 'en-US,en;q=0.8' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`the site answered ${res.status}`);
  const finalUrl = res.url || url;
  const final = parseWebUrl(finalUrl);
  if (!final || isPrivateHost(final.hostname)) throw new Error('it redirected to an address on your own network');
  const length = Number(res.headers.get('content-length') ?? 0);
  if (length > MAX_PAGE_BYTES) throw new Error('the page is too large');
  const body = await res.text();
  return { body: body.slice(0, MAX_PAGE_BYTES), type: res.headers.get('content-type') ?? '', finalUrl };
}

/**
 * Sites that refused LYLA since the app started; asking again only wastes a research step.
 * shortcut: kept in memory for this run only, persist it if sites stay blocked across restarts.
 */
const refused = new Set<string>();

/** Whether this address is on a site that already refused LYLA. */
export function refusesLyla(raw: string): boolean {
  const url = parseWebUrl(raw);
  return !!url && refused.has(url.hostname);
}

/** The query without quotes and search operators, which the plain-HTML search often can't match. */
export function plainQuery(query: string): string {
  return query
    .replace(/\b(?:site|inurl|intitle|filetype):\S+/gi, ' ')
    .replace(/["“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function searchWeb(query: string, fetcher: Fetcher): Promise<SearchResult[]> {
  const once = async (q: string) => {
    const { body } = await get(fetcher, `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, 'text/html');
    if (/anomaly-modal|challenge-form|captcha/i.test(body) && !body.includes('result__a')) {
      throw new Error('the search site asked for a human check');
    }
    return parseSearchResults(body);
  };
  const results = await once(query);
  const plain = plainQuery(query);
  return results.length || !plain || plain === query ? results : once(plain);
}

export async function readWebPage(raw: string, fetcher: Fetcher): Promise<{ title: string; url: string; text: string; truncated: boolean }> {
  const url = parseWebUrl(raw);
  if (!url) throw new Error('only http and https addresses can be read');
  if (isPrivateHost(url.hostname)) throw new Error('addresses on your own network are not read');
  if (refused.has(url.hostname)) throw new Error(`${url.hostname} already refused LYLA, so it was skipped; read a different result`);
  let page: Awaited<ReturnType<typeof get>>;
  try {
    page = await get(fetcher, url.href, 'text/html,text/plain;q=0.9');
  } catch (error) {
    if (error instanceof Error && /answered (401|403)$/.test(error.message)) refused.add(url.hostname);
    throw error;
  }
  const { body, type, finalUrl } = page;
  if (type && !/text\/(html|plain)|xhtml/i.test(type)) throw new Error(`it is not a web page (${type.split(';')[0]})`);
  const { title, text } = /text\/plain/i.test(type) ? { title: '', text: body.trim() } : pageText(body);
  return { title, url: finalUrl, text: text.slice(0, MAX_PAGE_CHARS), truncated: text.length > MAX_PAGE_CHARS };
}

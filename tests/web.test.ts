import { describe, expect, it } from 'vitest';
import { isPrivateHost, pageText, parseSearchResults, plainQuery, readWebPage, refusesLyla, searchWeb } from '../tools/web';

const html = (body: string, init: ResponseInit & { url?: string } = {}) => {
  const res = new Response(body, { headers: { 'content-type': 'text/html' }, ...init });
  if (init.url) Object.defineProperty(res, 'url', { value: init.url });
  return res;
};

// Trimmed from a real html.duckduckgo.com results page.
const RESULTS = `
<div class="result results_links"><h2 class="result__title">
<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwarframe.fandom.com%2Fwiki%2FExcalibur%2FPrime&amp;rut=15">Excalibur/Prime - WARFRAME Wiki | Fandom</a></h2>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=x"><b>Release</b> <b>Date</b>: December 18th, 2012 &#x27;Prime&#x27;</a></div>
<div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=shop">Buy now</a></div>
<div class="result"><a class="result__a" href="javascript:alert(1)">Bad</a></div>`;

describe('search results', () => {
  it('reads titles, real addresses and snippets, skipping ads and odd links', () => {
    expect(parseSearchResults(RESULTS)).toEqual([
      {
        title: 'Excalibur/Prime - WARFRAME Wiki | Fandom',
        url: 'https://warframe.fandom.com/wiki/Excalibur/Prime',
        snippet: "Release Date: December 18th, 2012 'Prime'",
      },
    ]);
  });

  it('reports a human check instead of returning nothing', async () => {
    await expect(searchWeb('x', async () => html('<form id="challenge-form">captcha</form>'))).rejects.toThrow(/human check/);
  });

  it('reports a failed request', async () => {
    await expect(searchWeb('x', async () => html('', { status: 503 }))).rejects.toThrow(/503/);
  });
});

describe('reading pages', () => {
  it('keeps the words and drops scripts, menus and markup', () => {
    const page = pageText(
      '<html><head><title>Excalibur &amp; co</title><style>p{}</style></head><body><nav>Menu</nav><p>Excalibur was the <b>first</b>.</p><script>evil()</script><p>Second</p></body></html>',
    );
    expect(page).toEqual({ title: 'Excalibur & co', text: 'Excalibur was the first.\nSecond' });
  });

  it('refuses addresses on this PC or the home network, before and after redirects', async () => {
    const ok = async () => html('<p>hi</p>');
    await expect(readWebPage('http://192.168.1.1/admin', ok)).rejects.toThrow(/own network/);
    await expect(readWebPage('http://localhost:3000', ok)).rejects.toThrow(/own network/);
    await expect(readWebPage('file:///C:/x', ok)).rejects.toThrow(/http/);
    await expect(readWebPage('https://example.com', async () => html('<p>hi</p>', { url: 'http://10.0.0.5/' }))).rejects.toThrow(
      /own network/,
    );
  });

  it('refuses files that are not pages', async () => {
    await expect(
      readWebPage('https://example.com/a.zip', async () => new Response('PK', { headers: { 'content-type': 'application/zip' } })),
    ).rejects.toThrow(/not a web page/);
  });

  it('tells private hosts from public ones', () => {
    for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.10', '169.254.1.1', '[::1]', 'nas.local']) {
      expect(isPrivateHost(host), host).toBe(true);
    }
    for (const host of ['example.com', '8.8.8.8', '172.32.0.1', 'fcbarcelona.com', 'wiki.warframe.com']) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });
});

describe('sites that refuse LYLA', () => {
  it('skips a site that answered 403 instead of asking again', async () => {
    let fetched = 0;
    const fetcher = async () => {
      fetched += 1;
      return html('no', { status: 403 });
    };
    await expect(readWebPage('https://blocked.example/a', fetcher)).rejects.toThrow(/answered 403/);
    await expect(readWebPage('https://blocked.example/b', fetcher)).rejects.toThrow(/already refused/);
    expect(fetched).toBe(1);
    expect(refusesLyla('https://blocked.example/c')).toBe(true);
    expect(refusesLyla('https://open.example/c')).toBe(false);
  });
});

describe('search retries', () => {
  it('drops quotes and site: when the exact search finds nothing', async () => {
    const asked: string[] = [];
    const results = await searchWeb('site:netflix.com "Valhalla" waterfall', async (url) => {
      asked.push(decodeURIComponent(String(url).split('q=')[1]!));
      return html(asked.length === 1 ? '<p>No results.</p>' : RESULTS);
    });
    expect(asked).toEqual(['site:netflix.com "Valhalla" waterfall', 'Valhalla waterfall']);
    expect(results).toHaveLength(1);
    expect(plainQuery('Valhalla waterfall')).toBe('Valhalla waterfall');
  });
});

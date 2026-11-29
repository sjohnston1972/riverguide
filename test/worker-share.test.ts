import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../src/worker/env.ts';
import worker from '../src/worker/index.ts';
import { withPreview } from '../src/worker/share.ts';
import { type FakeD1, sqliteD1 } from './sqlite-d1.ts';

const SHELL = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

let fake: FakeD1;
let assetRequests: string[];
const env = () =>
  ({
    DB: fake,
    PUBLIC_READ_LIMITER: { limit: async () => ({ success: true }) },
    ASSETS: {
      fetch: async (req: Request) => {
        assetRequests.push(req.url);
        return new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8', etag: '"shell"', 'x-frame-options': 'DENY' } });
      },
    },
  }) as unknown as AppEnv;
const ctx = () => ({ waitUntil: () => {}, passThroughOnException: () => {} }) as unknown as ExecutionContext;
const get = (path: string) => worker.fetch(new Request(`https://riverguide.test${path}`), env(), ctx());
const meta = (html: string, attr: string) => new RegExp(`<meta ${attr} content="([^"]*)"`).exec(html)?.[1];

beforeEach(async () => {
  fake = await sqliteD1();
  assetRequests = [];
  fake.sql.exec(`INSERT INTO sections (slug, name, river, region, grade_text, length_text, ukrgb_url) VALUES
    ('river-roy-upper-section', 'River Roy - Upper Section', 'River Roy', 'West Highlands', '3(4)', '2.5 km', ''),
    ('river-annan-johnstonebridge-to-st-mungos-church', 'River Annan - Johnstonebridge to St Mungo''s Church', 'River Annan', 'Southern Uplands', '1+ (2)', NULL, ''),
    ('falls-of-lora-tidal-rapid', 'Falls of Lora - Tidal rapid', 'Falls of Lora', 'West Highlands', 'Tidal rapid (up to 4+)', 'A few hundred metres', '')`);
});

describe('river page link previews', () => {
  it('sends the app shell with the river in the title, description and Open Graph tags', async () => {
    const res = await get('/river/river-roy-upper-section');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    const html = await res.text();
    expect(html).toContain('<title>River Roy - Upper Section | River Guide</title>');
    const description = 'Grade 3(4) · 2.5 km · West Highlands. Live SEPA river level, paddling band and rain outlook on River Guide.';
    expect(meta(html, 'name="description"')).toBe(description);
    expect(meta(html, 'property="og:description"')).toBe(description);
    expect(meta(html, 'property="og:title"')).toBe('River Roy - Upper Section');
    expect(meta(html, 'property="og:url"')).toBe('https://riverguide.test/river/river-roy-upper-section');
    expect(html).toContain('<link rel="canonical" href="https://riverguide.test/river/river-roy-upper-section" />');
    // Still the app: the same scripts, and the site-wide tags kept.
    expect(html).toContain('<script src="/theme-init.js"></script>');
    expect(meta(html, 'property="og:image"')).toBe('https://riverguide.clydeford.net/icons/icon-512.png');
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html.match(/property="og:title"/g)).toHaveLength(1);
    expect(assetRequests).toEqual(['https://riverguide.test/']);
  });

  it("keeps the shell's headers but drops its ETag, since the body differs", async () => {
    const res = await get('/river/river-roy-upper-section');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('etag')).toBeNull();
  });

  it('escapes names and skips missing facts', async () => {
    const html = await (await get('/river/river-annan-johnstonebridge-to-st-mungos-church')).text();
    expect(html).toContain('<title>River Annan - Johnstonebridge to St Mungo\'s Church | River Guide</title>');
    expect(meta(html, 'name="description"')).toBe('Grade 1+ (2) · Southern Uplands. Live SEPA river level, paddling band and rain outlook on River Guide.');
  });

  it('describes the Falls of Lora by its tides', async () => {
    const html = await (await get('/river/falls-of-lora-tidal-rapid')).text();
    expect(meta(html, 'name="description"')).toBe('Tidal rapid (up to 4+) · A few hundred metres · West Highlands. Tide times and when the rapid runs on River Guide.');
  });

  it('matches the app: any case, and a trailing slash', async () => {
    for (const path of ['/river/River-Roy-Upper-Section', '/river/river-roy-upper-section/']) {
      expect(meta(await (await get(path)).text(), 'property="og:title"'), path).toBe('River Roy - Upper Section');
    }
  });

  it('sends the plain shell for an unknown river or an odd path, for the app to show "not found"', async () => {
    for (const path of ['/river/no-such-river', '/river/a/b', '/river/']) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).toBe(SHELL);
    }
  });

  it('sends the plain shell if the database fails', async () => {
    fake.prepare = () => {
      throw new Error('D1 down');
    };
    expect(await (await get('/river/river-roy-upper-section')).text()).toBe(SHELL);
  });
});

describe('withPreview', () => {
  const p = { name: 'A "quoted" <river> & co', title: 'T & <t>', description: 'D "d"', url: 'https://x.test/river/a' };

  it('escapes every value', () => {
    const html = withPreview(SHELL, p);
    expect(html).toContain('<title>T &amp; &lt;t&gt;</title>');
    expect(html).toContain('<meta property="og:title" content="A &quot;quoted&quot; &lt;river&gt; &amp; co" />');
    expect(html).toContain('<meta name="description" content="D &quot;d&quot;" />');
  });

  it("adds tags the shell doesn't have before </head>", () => {
    const html = withPreview('<html><head><title>x</title></head><body></body></html>', p);
    expect(html).toMatch(/<meta property="og:url" content="https:\/\/x.test\/river\/a" \/>\s*<link rel="canonical"[^>]*>\s*<\/head>/);
    expect(html).toContain('<meta property="og:title" content="A &quot;quoted&quot; &lt;river&gt; &amp; co" />');
  });

  it('treats $ in a name literally', () => {
    expect(withPreview(SHELL, { ...p, title: "$& $1 River$'" })).toContain("<title>$&amp; $1 River$'</title>");
  });
});

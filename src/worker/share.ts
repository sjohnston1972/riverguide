// Link previews for shared river pages. Chat apps and search engines read the page's <head> without
// running the app, so /river/:slug is sent with that river's own title and description in place of
// the home page's. Everything else about the page is the ordinary app shell.

export interface SharePreview {
  /** The river's name: og:title (og:site_name says River Guide). */
  name: string;
  /** The page title, as the app sets it. */
  title: string;
  description: string;
  /** Absolute URL of the page, for og:url and the canonical link. */
  url: string;
}

interface SectionRow {
  name: string;
  region: string;
  grade_text: string;
  length_text: string | null;
}

const LORA_SLUG = 'falls-of-lora-tidal-rapid';

/** The preview for a river page, or null when there is no such river. */
export async function riverPreview(db: D1Database, slug: string, origin: string): Promise<SharePreview | null> {
  const row = await db
    .prepare('SELECT name, region, grade_text, length_text FROM sections WHERE slug = ?')
    .bind(slug)
    .first<SectionRow>();
  if (!row) return null;
  const grade = /^\d/.test(row.grade_text) ? `Grade ${row.grade_text}` : row.grade_text;
  const facts = [grade, row.length_text, row.region].filter(Boolean).join(' · ');
  const what = slug === LORA_SLUG ? 'Tide times and when the rapid runs' : 'Live SEPA river level, paddling band and rain outlook';
  return { name: row.name, title: `${row.name} | River Guide`, description: `${facts}. ${what} on River Guide.`, url: `${origin}/river/${slug}` };
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The app shell with a river's preview: its title, description and Open Graph tags replace the
 * home page's (index.html), and a canonical link is added. Tags the shell lacks are added before </head>.
 */
export function withPreview(html: string, p: SharePreview): string {
  const title = escape(p.title);
  const name = escape(p.name);
  const description = escape(p.description);
  const url = escape(p.url);
  const set: [RegExp, string][] = [
    [/<title>[^<]*<\/title>/, `<title>${title}</title>`],
    [/<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${description}" />`],
    [/<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${name}" />`],
    [/<meta property="og:description" content="[^"]*"\s*\/?>/, `<meta property="og:description" content="${description}" />`],
    [/<meta property="og:url" content="[^"]*"\s*\/?>/, `<meta property="og:url" content="${url}" />`],
    [/<link rel="canonical" href="[^"]*"\s*\/?>/, `<link rel="canonical" href="${url}" />`],
  ];
  let out = html;
  const missing: string[] = [];
  for (const [re, tag] of set) {
    if (re.test(out)) out = out.replace(re, () => tag);
    else missing.push(tag);
  }
  return missing.length ? out.replace('</head>', () => `    ${missing.join('\n    ')}\n  </head>`) : out;
}

import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { OutlookAccuracy, PublicConfig } from '../shared/types.ts';
import { UpstreamError } from '../shared/upstream.ts';
import { getForecastAccuracy, gaugeAccuracy } from './accuracy.ts';
import { getGauge, getSection, listSections, weatherPoint } from './data.ts';
import { accuracyKey, cachedJson, forecastAccuracyKey, gaugeAccuracyKey, loraKey, purgeSections, releasesKey, sectionKey, sectionsKey } from './edgecache.ts';
import { type AppEnv, flag } from './env.ts';
import {
  SESSION_COOKIE,
  ipHash,
  ipNetwork,
  pruneChatUsage,
  readCookie,
  sessionCookie,
  signSession,
  spendCapMicrodollars,
  spentToday,
  takeDailyQuota,
  verifySession,
  verifyTurnstile,
} from './guard.ts';
import { HISTORY_PERIODS, type HistoryPeriod, levelHistory, pollReadings, refreshGaugeMetadata, refreshRisingFallingIds, thinHistory } from './poll.ts';
import { communityEnabled, registerCommunityRoutes, retryReportLevels } from './community.ts';
import { feedbackEnabled, registerFeedbackRoutes } from './feedback.ts';
import { ACCURACY_KEY, runDailyLearning } from './learning.ts';
import { refreshFreshets } from './freshets.ts';
import { loraOverview, releasesOverview } from './schedules.ts';
import { configureSepa } from './sepa-auth.ts';
import { getRainSeries, getWeather } from './weather.ts';
import { riverPreview, withPreview } from './share.ts';

type HonoEnv = { Bindings: AppEnv };
const app = new Hono<HonoEnv>();

const chatEnabled = (env: AppEnv) => flag(env.CHAT_ENABLED) && Boolean(env.ANTHROPIC_API_KEY && env.SESSION_SECRET);

app.use('*', async (c, next) => {
  configureSepa(c.env);
  await next();
});

/**
 * Request body caps, checked before any handler parses JSON. Chat is the largest legitimate body: the
 * client sends at most 30 turns of up to 4,000 chars (and only the last 12 are used). Everything else
 * is far smaller; feedback, the largest, is up to 8,000 chars, so 32 KB leaves room for multi-byte text.
 */
const CHAT_MAX_BODY = 512 * 1024;
const API_MAX_BODY = 32 * 1024;
const tooLarge = (c: Context<HonoEnv>) => c.json({ error: 'too_large', message: 'That request is too large.' }, 413);
const chatBodyLimit = bodyLimit({ maxSize: CHAT_MAX_BODY, onError: tooLarge });
const apiBodyLimit = bodyLimit({ maxSize: API_MAX_BODY, onError: tooLarge });
app.use('/api/*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const site = c.req.header('sec-fetch-site');
    if ((origin && origin !== new URL(c.req.url).origin) || site === 'cross-site' || site === 'same-site') {
      return c.json({ error: 'forbidden', message: 'Please send this from River Guide.' }, 403);
    }
  }
  await next();
});
app.use('/api/*', (c, next) => (c.req.path === '/api/chat' ? chatBodyLimit : apiBodyLimit)(c, next));

app.onError((err, c) => {
  console.error(err);
  if (err instanceof UpstreamError) {
    return c.json({ error: 'upstream', message: `${err.source} isn't responding just now. Try again in a few minutes.` }, 502);
  }
  return c.json({ error: 'Internal error' }, 500);
});

/** SEPA itself usually lags 15–45 minutes. */
const HEALTH_MAX_AGE_MIN = 90;

// For an uptime monitor: 503 when the 15-minute poll has stopped bringing in new readings.
app.get('/api/health', async (c) => {
  const now = Math.floor(Date.now() / 1000);
  const r = await c.env.DB.prepare(`
    SELECT max(reading) AS latest, sum(reading BETWEEN ? AND ?) AS fresh, count(*) AS gauges
    FROM (SELECT unixepoch(level_at) AS reading FROM gauges)`)
    .bind(now - HEALTH_MAX_AGE_MIN * 60, now)
    .first<{ latest: number | null; fresh: number | null; gauges: number }>();
  const age = r?.latest != null ? Math.round((now - r.latest) / 60) : null;
  const ok = Boolean(r?.gauges && (r.fresh ?? 0) * 2 >= r.gauges);
  c.header('cache-control', 'no-store');
  return c.json({ ok, latest_level_at: r?.latest != null ? new Date(r.latest * 1000).toISOString() : null,
    age_minutes: age, gauges_fresh: r?.fresh ?? 0, gauges: r?.gauges ?? 0 }, ok ? 200 : 503);
});

app.get('/api/config', (c) => {
  const body: PublicConfig = {
    turnstile_site_key: c.env.TURNSTILE_SITE_KEY || null,
    chat_enabled: chatEnabled(c.env),
    community_enabled: communityEnabled(c.env),
    feedback_enabled: feedbackEnabled(c.env),
    show_full_guide_text: flag(c.env.SHOW_FULL_GUIDE_TEXT),
  };
  return c.json(body);
});

const limitPublicReads = async (c: Context<HonoEnv>, next: () => Promise<void>) => {
  const limiter = c.env.PUBLIC_READ_LIMITER;
  if (!(await limiter.limit({ key: ipNetwork(c.req.header('cf-connecting-ip') ?? 'local') })).success) {
    return c.json({ error: 'rate', message: 'Slow down a little and try again in a minute.' }, 429);
  }
  await next();
};

// Section list and pages: edge-cached and purged when a poll, a community report or the release schedule
// changes them; browsers always revalidate (ETag), since statuses can change at any of those moments.
app.get('/api/sections', async (c) => {
  return (await cachedJson(c.req.raw, sectionsKey(), 300, c.executionCtx as ExecutionContext, () => listSections(c.env.DB)))!;
});

// How tomorrow's outlook has done lately (About page); worked out by the 07:22 job.
app.get('/api/outlook/accuracy', async (c) => {
  const res = await cachedJson(c.req.raw, accuracyKey(), 3600, c.executionCtx as ExecutionContext, async () => {
    const row = await c.env.DB.prepare('SELECT value FROM site_stats WHERE key = ?').bind(ACCURACY_KEY).first<{ value: string }>();
    return row ? (JSON.parse(row.value) as OutlookAccuracy) : null;
  });
  return res ?? c.json({ error: 'Not found' }, 404);
});

// The Accuracy page: every gauge's figures (worked out by the 07:22 job), and one gauge day by day.
app.get('/api/accuracy', limitPublicReads, async (c) => {
  return (await cachedJson(c.req.raw, forecastAccuracyKey(), 1800, c.executionCtx as ExecutionContext, () => getForecastAccuracy(c.env.DB)))!;
});

app.get('/api/accuracy/:no', limitPublicReads, async (c) => {
  const no = c.req.param('no');
  if (!no || !/^\w{1,20}$/.test(no)) return c.json({ error: 'Not found' }, 404);
  const res = await cachedJson(c.req.raw, gaugeAccuracyKey(no), 1800, c.executionCtx as ExecutionContext, () => gaugeAccuracy(c.env.DB, no), 300);
  return res ?? c.json({ error: 'Not found' }, 404);
});

app.get('/api/releases', async (c) => {
  return (await cachedJson(c.req.raw, releasesKey(), 300, c.executionCtx as ExecutionContext, () => releasesOverview(c.env.DB)))!;
});

app.get('/api/tides/lora', async (c) => {
  return (await cachedJson(c.req.raw, loraKey(), 900, c.executionCtx as ExecutionContext, async () => loraOverview(60)))!;
});

app.get('/api/sections/:slug', limitPublicReads, async (c) => {
  const slug = c.req.param('slug');
  if (!slug || slug.length > 200) return c.json({ error: 'Not found' }, 404);
  // Not purged after each poll (one key per section), so a shorter TTL.
  const res = await cachedJson(c.req.raw, sectionKey(slug), 120, c.executionCtx as ExecutionContext, async () => {
    const found = await getSection(c.env.DB, slug);
    if (!found) return null;
    const showGuide = flag(c.env.SHOW_FULL_GUIDE_TEXT) && found.guide;
    return showGuide ? { ...found.detail, guide: found.guide } : found.detail;
  }, 30);
  return res ?? c.json({ error: 'Not found' }, 404);
});

app.get('/api/gauges/:no/history', limitPublicReads, async (c) => {
  const period = (c.req.query('period') ?? 'P2D') as HistoryPeriod;
  if (!HISTORY_PERIODS.includes(period)) return c.json({ error: 'Bad period' }, 400);
  const no = c.req.param('no');
  const g = no ? await getGauge(c.env.DB, no) : null;
  if (!g) return c.json({ error: 'Not found' }, 404);
  const history = await levelHistory(g.station_no, g.ts_id, period, c.executionCtx as ExecutionContext, (points) => retryReportLevels(c.env.DB, g.station_no, points));
  // The outage fallback is re-checked with SEPA every 2 minutes (poll.ts), so browsers mustn't hold it for longer.
  c.header('cache-control', `public, max-age=${history.unavailable ? 60 : 300}`);
  return c.json({ ...history, points: thinHistory(history.points) });
});

app.get('/api/gauges/:no/rain', limitPublicReads, async (c) => {
  const period = (c.req.query('period') ?? 'P2D') as HistoryPeriod;
  if (!HISTORY_PERIODS.includes(period)) return c.json({ error: 'Bad period' }, 400);
  const no = c.req.param('no');
  const g = no ? await getGauge(c.env.DB, no) : null;
  if (!g) return c.json({ error: 'Not found' }, 404);
  const rain = await getRainSeries(g.station_no, g.lat, g.lon, period, c.executionCtx as ExecutionContext);
  c.header('cache-control', 'public, max-age=900');
  return c.json(rain);
});

app.get('/api/weather', limitPublicReads, async (c) => {
  const rawLat = c.req.query('lat')?.trim();
  const rawLon = c.req.query('lon')?.trim();
  if (!rawLat || !rawLon) return c.json({ error: 'Enter both a latitude and a longitude.' }, 400);
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 54 || lat > 61.5 || lon < -9 || lon > 0) {
    return c.json({ error: 'The location must be in Scotland.' }, 400);
  }
  const point = await weatherPoint(c.env.DB, lat, lon);
  if (!point) return c.json({ error: 'No river section or gauge at that location.' }, 404);
  const weather = await getWeather(point.lat, point.lon, c.executionCtx as ExecutionContext);
  c.header('cache-control', 'public, max-age=900');
  return c.json(weather);
});

// Exchange a Turnstile token for a short-lived chat session cookie.
app.post('/api/chat/session', async (c) => {
  if (!chatEnabled(c.env)) return c.json({ error: 'Chat is not available' }, 503);
  const { token } = await c.req.json<{ token?: string }>().catch(() => ({ token: undefined }));
  if (c.env.TURNSTILE_SECRET) {
    const ok = typeof token === 'string' && (await verifyTurnstile(c.env.TURNSTILE_SECRET, token, c.req.header('cf-connecting-ip') ?? null));
    if (!ok) return c.json({ error: 'Verification failed. Please refresh and try again.' }, 403);
  }
  c.header('set-cookie', sessionCookie(await signSession(c.env.SESSION_SECRET!)));
  return c.json({ ok: true });
});

app.post('/api/chat', async (c) => {
  const env = c.env;
  if (!chatEnabled(env)) return c.json({ error: 'Chat is not available' }, 503);
  if (!(await verifySession(env.SESSION_SECRET!, readCookie(c.req.header('cookie') ?? null, SESSION_COOKIE)))) {
    return c.json({ error: 'session', message: 'Chat session expired. Please verify again.' }, 401);
  }

  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const { success } = await env.CHAT_LIMITER.limit({ key: ip });
  if (!success) return c.json({ error: 'rate', message: 'Slow down a little — try again in a minute.' }, 429);

  // Loaded on demand: the chat module pulls in the Anthropic SDK (most of the bundle), unused while chat is off.
  const { ChatBody, chatStream } = await import('./chat/handler.ts');
  const parsed = ChatBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || parsed.data.messages.at(-1)?.role !== 'user') {
    return c.json({ error: 'bad_request', message: 'Invalid chat request.' }, 400);
  }

  if ((await spentToday(env.DB)) >= spendCapMicrodollars(env)) {
    return c.json({ error: 'cap', message: "River Guide's chat has reached today's limit. The river pages still work, and chat will be back tomorrow." }, 503);
  }
  const perIp = Number(env.DAILY_MESSAGES_PER_IP) || 40;
  if (!(await takeDailyQuota(env.DB, await ipHash(env.SESSION_SECRET!, ip), perIp))) {
    return c.json({ error: 'quota', message: `You've reached today's limit of ${perIp} questions. Chat resets at midnight UTC.` }, 429);
  }

  return chatStream(env, c.executionCtx as ExecutionContext, parsed.data);
});

registerCommunityRoutes(app);
registerFeedbackRoutes(app);

app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

// River pages (run_worker_first in wrangler.jsonc): the app shell with the river's own link preview.
// Any trouble finding the river just sends the shell as it is; the app shows its own "not found".
app.get('/river/*', async (c) => {
  const shell = await c.env.ASSETS.fetch(new Request(new URL('/', c.req.url)));
  const slug = /^\/river\/([a-z0-9-]{1,120})\/?$/i.exec(c.req.path)?.[1]?.toLowerCase();
  if (!shell.ok || !slug) return shell;
  const preview = await riverPreview(c.env.DB, slug, new URL(c.req.url).origin).catch((e) => {
    console.error('river preview failed', e);
    return null;
  });
  if (!preview) return shell;
  const headers = new Headers(shell.headers);
  // The body differs from index.html's, so its validators don't apply.
  headers.delete('etag');
  headers.delete('last-modified');
  headers.delete('content-length');
  return new Response(withPreview(await shell.text(), preview), { status: 200, headers });
});

/** The daily outlook snapshot, check and re-learn (learning.ts): 07:22 UK time, whether BST or GMT. */
const LEARNING_CRON = '22 6,7 * * *';

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    configureSepa(env);
    if (event.cron === LEARNING_CRON) {
      // Runs at 06:22 and 07:22 UTC; only the one that is 07:22 in the UK (BST or GMT) does the work.
      const ukHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(new Date(event.scheduledTime));
      if (ukHour !== '07') return;
      ctx.waitUntil(runDailyLearning(env.DB, new Date(event.scheduledTime)).then((s) => console.log(`outlook learning: ${s}`), (e) => console.error('outlook learning failed', e)));
      return;
    }
    if (event.cron === '7 3 * * *') {
      // Metadata first, so gauges new to SEPA also get their rising/falling series id.
      ctx.waitUntil(
        (async () => {
          console.log(`gauge metadata refreshed: ${await refreshGaugeMetadata(env.DB)}`);
          console.log(`SEPA rising/falling ids refreshed: ${await refreshRisingFallingIds(env.DB)}`);
        })().catch((e) => console.error('gauge metadata refresh failed', e)),
      );
      for (const table of ['deleted_report_usage', 'feedback_usage']) {
        ctx.waitUntil(env.DB.prepare(`DELETE FROM ${table} WHERE day < date('now')`).run()
          .catch((e) => console.error(`daily usage prune failed for ${table}`, e)));
      }
      ctx.waitUntil(pruneChatUsage(env.DB).then((n) => n && console.log(`chat usage rows deleted: ${n}`), (e) => console.error('chat usage prune failed', e)));
      ctx.waitUntil(
        refreshFreshets(env.DB).then(
          async (n) => {
            console.log(`dam releases refreshed: ${n}`);
            await Promise.all([purgeSections(), caches.default.delete(releasesKey())]);
          },
          (e) => console.error('dam releases refresh failed', e),
        ),
      );
      return;
    }
    if (event.cron !== '*/15 * * * *') return;
    // First run after deploy (or a wiped table): load dam releases without waiting for 03:07.
    ctx.waitUntil(
      (async () => {
        if (await env.DB.prepare('SELECT 1 FROM freshets LIMIT 1').first()) return;
        console.log(`dam releases loaded: ${await refreshFreshets(env.DB)}`);
        await caches.default.delete(releasesKey());
      })().catch((e) => console.error('dam releases load failed', e)),
    );
    // Levels, trends and (hourly, or after UK midnight) rain, then outlooks, in one pass.
    ctx.waitUntil(
      pollReadings(env.DB).then(
        async (r) => {
          if (r.written) await purgeSections();
          console.log(
            `poll: ${r.levels} levels, ${r.empty} empty, ${r.written} rows written` +
              (r.rain == null ? '' : `, rain for ${r.rain}`) +
              (r.failedBatches ? `, ${r.failedBatches} batches FAILED` : ''),
          );
        },
        (e) => console.error('poll failed', e),
      ),
    );
  },
} satisfies ExportedHandler<AppEnv>;

// Community level reports: submit, vote, flag, and derive community bands.

import type { Context, Hono } from 'hono';
import { z } from 'zod/mini';
import { BAND_RULES, type CalibrationPoint, deriveBand, evidenceOf, levelAt, reportLevelRange, REPORT_LEVEL_GAP_MS, VERDICTS, type Verdict } from '../shared/community.ts';
import { ukToday } from '../shared/status.ts';
import type { CommunityReport, CommunityReports, LevelHistory } from '../shared/types.ts';
import { getGauge, headlineStation } from './data.ts';
import { purgeSections } from './edgecache.ts';
import { type AppEnv, flag } from './env.ts';
import { DEVICE_COOKIE, deviceCookie, ipHash, ipNetwork, localTurnstileBypass, readCookie, signDevice, today, verifyDevice, verifyTurnstile } from './guard.ts';
import { levelHistory } from './poll.ts';

const MAX_REPORTS_PER_IP_PER_DAY = 10;
const LIST_LIMIT = 50;
/** A report with "not for me" from this many people, outnumbering agreements, stops counting. */
const DISPUTED_AT = 3;
/** Notes flagged by this many people are hidden. */
const NOTE_HIDDEN_AT = 3;
/** "Same for me" votes add at most this much weight to one report. */
const MAX_AGREE_WEIGHT = 3;
/** One person per hashed IP; votes and flags from before ip_hash was recorded count per device. */
const VOTER = 'COALESCE(v.ip_hash, v.device)';
/**
 * Agrees and disagrees per person, not counting the author's own connection, over `reports r LEFT JOIN
 * report_votes v`. Shared by the band (calibrationPoints) and the counts shown, so the two always agree.
 */
const VOTE_COUNTS = `COUNT(DISTINCT CASE WHEN v.vote = 1 AND ${VOTER} != r.ip_hash THEN ${VOTER} END) AS agrees,
              COUNT(DISTINCT CASE WHEN v.vote = -1 AND ${VOTER} != r.ip_hash THEN ${VOTER} END) AS disagrees`;

export const communityEnabled = (env: AppEnv) => flag(env.COMMUNITY_ENABLED) && Boolean(env.SESSION_SECRET);

const NewReportBody = z.object({
  verdict: z.enum(VERDICTS),
  paddled_at: z.iso.datetime({ offset: true }),
  note: z.optional(z.string().check(z.maxLength(1000))),
});
const VoteBody = z.object({ vote: z.union([z.literal(1), z.literal(-1), z.literal(0)]) });

/** Trim, drop control characters, collapse whitespace, cap length. */
export function cleanNote(note: string | undefined): string | null {
  if (!note) return null;
  const t = note
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
  return t || null;
}

interface PointRow {
  level: number | null;
  level_min?: number | null;
  level_max?: number | null;
  verdict: Verdict;
  ip_hash: string;
  paddled_at: string;
  agrees: number;
  disagrees: number;
}

/** The UK calendar day of an instant: what the paddler picked, not the UTC date (they differ around midnight in BST). */
export const ukDay = (iso: string): string => ukToday(new Date(iso));

async function hasReportLevelRange(db: D1Database): Promise<boolean> {
  const { results } = await db.prepare('PRAGMA table_info(reports)').all<{ name: string }>();
  return results.some((r) => r.name === 'level_min') && results.some((r) => r.name === 'level_max');
}

async function calibrationPoints(db: D1Database, slug: string, stationNo: string): Promise<CalibrationPoint[]> {
  const { results } = await db
    .prepare(
      `SELECT r.*,
              ${VOTE_COUNTS}
       FROM reports r LEFT JOIN report_votes v ON v.report_id = r.id
       WHERE r.slug = ? AND r.station_no = ? AND r.hidden = 0
       GROUP BY r.id`,
    )
    .bind(slug, stationNo)
    .all<PointRow>();
  return results
    .filter((r) => !(r.disagrees >= DISPUTED_AT && r.disagrees > r.agrees))
    .flatMap((r) => {
      const level = r.level ?? r.level_min;
      if (level == null) return [];
      return [{ level, level_min: r.level_min, level_max: r.level_max, verdict: r.verdict, weight: 1 + Math.min(r.agrees, MAX_AGREE_WEIGHT), person: r.ip_hash, day: ukDay(r.paddled_at) }];
    });
}

/** Recompute (or remove) the community band for each gauge a section has reports against. */
export async function recomputeBands(db: D1Database, slug: string): Promise<void> {
  const { results: stations } = await db
    .prepare(`SELECT station_no, max(has_band) AS has_band FROM (
      SELECT station_no, 0 AS has_band FROM reports
      WHERE slug = ? AND station_no IS NOT NULL AND hidden = 0
      UNION ALL SELECT station_no, 1 FROM community_bands WHERE slug = ?
    ) GROUP BY station_no`)
    .bind(slug, slug)
    .all<{ station_no: string; has_band: number }>();
  const stmts: D1PreparedStatement[] = [];
  for (const { station_no, has_band } of stations) {
    const est = await db
      .prepare(`SELECT min_level, max_level FROM section_gauges WHERE slug = ? AND station_no = ? AND basis != 'manual'`)
      .bind(slug, station_no)
      .first<{ min_level: number | null; max_level: number | null }>();
    const band = deriveBand(await calibrationPoints(db, slug, station_no), { min: est?.min_level ?? null, max: est?.max_level ?? null });
    if (!band && !has_band) continue;
    stmts.push(
      band
        ? db
            .prepare(
              `INSERT INTO community_bands (slug, station_no, min_level, max_level, reports, people, confidence, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(slug, station_no) DO UPDATE SET min_level = excluded.min_level, max_level = excluded.max_level,
                 reports = excluded.reports, people = excluded.people, confidence = excluded.confidence, updated_at = excluded.updated_at
               WHERE community_bands.min_level IS NOT excluded.min_level OR community_bands.max_level IS NOT excluded.max_level
                 OR community_bands.reports IS NOT excluded.reports OR community_bands.people IS NOT excluded.people
                 OR community_bands.confidence IS NOT excluded.confidence`,
            )
            .bind(slug, station_no, band.min_level, band.max_level, band.reports, band.people, band.confidence, new Date().toISOString())
        : db.prepare('DELETE FROM community_bands WHERE slug = ? AND station_no = ?').bind(slug, station_no),
    );
  }
  const changes = stmts.length ? await db.batch(stmts) : [];
  // A band change moves statuses on the list and this section's page.
  if (changes.some((r) => r.meta.changes)) await purgeSections(slug);
}

// Retry when a normal history request already brought back fresh readings.
export async function retryReportLevels(db: D1Database, station: string, points: LevelHistory['points']): Promise<void> {
  const from = new Date(Date.parse(points[0].t) - REPORT_LEVEL_GAP_MS).toISOString();
  const to = new Date(Date.parse(points[points.length - 1].t) + REPORT_LEVEL_GAP_MS).toISOString();
  const { results } = await db.prepare(
    `SELECT id, slug, paddled_at, created_at FROM reports
     WHERE station_no = ? AND level IS NULL AND hidden = 0 AND paddled_at BETWEEN ? AND ?`,
  ).bind(station, from, to).all<{ id: string; slug: string; paddled_at: string; created_at: string }>();
  const withRange = results.length > 0 && await hasReportLevelRange(db);
  const affected = new Set<string>();
  for (const r of results) {
    const when = Date.parse(r.paddled_at);
    const level = levelAt(points, when);
    if (level == null) continue;
    const range = withRange ? reportLevelRange(points, when, Date.parse(r.created_at)) : null;
    const saved = range
      ? await db.prepare(`UPDATE reports SET level = ?,
          level_min = min(coalesce(level_min, ?), coalesce(?, level_min)),
          level_max = max(coalesce(level_max, ?), coalesce(?, level_max))
          WHERE id = ? AND level IS NULL`).bind(level, range.min, range.min, range.max, range.max, r.id).run()
      : await db.prepare('UPDATE reports SET level = ? WHERE id = ? AND level IS NULL').bind(level, r.id).run();
    if (saved.meta.changes) affected.add(r.slug);
  }
  for (const slug of affected) await recomputeBands(db, slug);
}

interface ReportRow {
  id: string;
  slug: string;
  station_no: string | null;
  gauge_name: string | null;
  paddled_at: string;
  level: number | null;
  verdict: Verdict;
  note: string | null;
  note_hidden: number;
  device: string;
  created_at: string;
  agrees: number;
  disagrees: number;
  my_vote: number | null;
}

function toReport(r: ReportRow, device: string | null): CommunityReport {
  return {
    id: r.id,
    station_no: r.station_no,
    gauge_name: r.gauge_name,
    paddled_at: r.paddled_at,
    level: r.level,
    verdict: r.verdict,
    note: r.note_hidden ? null : r.note,
    created_at: r.created_at,
    agrees: r.agrees,
    disagrees: r.disagrees,
    my_vote: r.my_vote ?? 0,
    mine: device != null && r.device === device,
  };
}

/** Reports with their gauge name, per-person vote counts and this device's own vote; ?1 is the device. */
const REPORT_SELECT = `SELECT r.*, g.name AS gauge_name,
              ${VOTE_COUNTS},
              MAX(CASE WHEN v.device = ?1 THEN v.vote END) AS my_vote
       FROM reports r
       LEFT JOIN report_votes v ON v.report_id = r.id
       LEFT JOIN gauges g ON g.station_no = r.station_no`;

export async function listReports(db: D1Database, slug: string, device: string | null): Promise<CommunityReport[]> {
  const { results } = await db
    .prepare(`${REPORT_SELECT} WHERE r.slug = ?2 AND r.hidden = 0 GROUP BY r.id ORDER BY r.paddled_at DESC LIMIT ${LIST_LIMIT}`)
    .bind(device ?? '', slug)
    .all<ReportRow>();
  return results.map((r) => toReport(r, device));
}

/** One visible report by id, in the same shape as listReports (which only returns the newest 50). */
export async function getReport(db: D1Database, id: string, device: string | null): Promise<CommunityReport | null> {
  const row = await db
    .prepare(`${REPORT_SELECT} WHERE r.id = ?2 AND r.hidden = 0 GROUP BY r.id`)
    .bind(device ?? '', id)
    .first<ReportRow>();
  return row ? toReport(row, device) : null;
}

async function deviceOf(env: AppEnv, cookieHeader: string | undefined): Promise<string | null> {
  return env.SESSION_SECRET ? verifyDevice(env.SESSION_SECRET, readCookie(cookieHeader ?? null, DEVICE_COOKIE)) : null;
}

const clientIp = (c: Context<{ Bindings: AppEnv }>) => c.req.header('cf-connecting-ip') ?? 'local';

/** Per-IP burst limit shared by every community write (reports, votes, flags, deletes, the bot check). */
async function overLimit(c: Context<{ Bindings: AppEnv }>): Promise<Response | null> {
  if ((await c.env.COMMUNITY_LIMITER.limit({ key: ipNetwork(clientIp(c)) })).success) return null;
  return c.json({ error: 'rate', message: 'Slow down a little — try again in a minute.' }, 429);
}

export function registerCommunityRoutes(app: Hono<{ Bindings: AppEnv }>): void {
  const disabled = { error: 'disabled', message: 'Community reports are switched off at the moment.' };

  app.get('/api/sections/:slug/reports', async (c) => {
    const slug = c.req.param('slug');
    const found = await headlineStation(c.env.DB, slug);
    if (!found) return c.json({ error: 'Not found' }, 404);
    const device = await deviceOf(c.env, c.req.header('cookie'));
    const station = found.station_no;
    const [reports, band, points] = await Promise.all([
      listReports(c.env.DB, slug, device),
      station
        ? c.env.DB.prepare('SELECT * FROM community_bands WHERE slug = ? AND station_no = ?').bind(slug, station).first<CommunityReports['band'] & object>()
        : null,
      station ? calibrationPoints(c.env.DB, slug, station) : Promise.resolve([]),
    ]);
    const body: CommunityReports = {
      reports,
      band: band
        ? { station_no: band.station_no, min_level: band.min_level, max_level: band.max_level, reports: band.reports, people: band.people, confidence: band.confidence }
        : null,
      progress: { ...evidenceOf(points), need: { ...BAND_RULES } },
      verified: device != null,
      enabled: communityEnabled(c.env),
    };
    c.header('cache-control', 'no-store');
    return c.json(body);
  });

  // One bot check per device -> long-lived signed device cookie.
  app.post('/api/community/verify', async (c) => {
    if (!communityEnabled(c.env)) return c.json(disabled, 503);
    const limited = await overLimit(c);
    if (limited) return limited;
    const { token } = await c.req.json<{ token?: string }>().catch(() => ({ token: undefined }));
    if (!c.env.TURNSTILE_SECRET && !localTurnstileBypass(c.req.url)) return c.json(disabled, 503);
    if (c.env.TURNSTILE_SECRET) {
      const ok = typeof token === 'string' && (await verifyTurnstile(c.env.TURNSTILE_SECRET, token, c.req.header('cf-connecting-ip') ?? null));
      if (!ok) return c.json({ error: 'verify', message: 'Verification failed. Please try again.' }, 403);
    }
    c.header('set-cookie', deviceCookie(await signDevice(c.env.SESSION_SECRET!)));
    return c.json({ ok: true });
  });

  app.post('/api/sections/:slug/reports', async (c) => {
    const env = c.env;
    if (!communityEnabled(env)) return c.json(disabled, 503);
    const device = await deviceOf(env, c.req.header('cookie'));
    if (!device) return c.json({ error: 'verify', message: 'Please complete the quick check first.' }, 401);
    const limited = await overLimit(c);
    if (limited) return limited;
    const ip = clientIp(c);
    const parsed = NewReportBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'bad_request', message: 'Please choose how it was and when you paddled.' }, 400);

    const slug = c.req.param('slug');
    const found = await headlineStation(env.DB, slug);
    if (!found) return c.json({ error: 'Not found' }, 404);

    const when = Date.parse(parsed.data.paddled_at);
    const now = Date.now();
    if (when > now + 15 * 60_000 || when < now - 7 * 24 * 3_600_000) {
      return c.json({ error: 'bad_request', message: 'Reports can cover the last 7 days.' }, 400);
    }
    const paddledAt = new Date(when).toISOString();
    const ipH = await ipHash(env.SESSION_SECRET!, ip);

    const day = ukDay(paddledAt);
    const dayStart = (date: string) => {
      const midnight = Date.parse(date);
      const earlier = new Date(midnight - 3_600_000).toISOString();
      return ukDay(earlier) === date ? earlier : new Date(midnight).toISOString();
    };
    const from = dayStart(day);
    const to = dayStart(new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10));
    const createdAt = new Date(now).toISOString();
    const quotaDay = today(new Date(now));
    const checks = `SELECT EXISTS (
        SELECT 1 FROM reports WHERE slug = ? AND (device = ? OR ip_hash = ?)
          AND hidden = 0 AND paddled_at >= ? AND paddled_at < ?
      ) AS duplicate,
      (SELECT count(*) FROM reports WHERE ip_hash = ? AND created_at >= ?) +
      COALESCE((SELECT count FROM deleted_report_usage WHERE day = ? AND ip_hash = ?), 0) AS used`;
    const limits = [slug, device, ipH, from, to, ipH, quotaDay, quotaDay, ipH];
    const rejected = async () => {
      const state = await env.DB.prepare(checks).bind(...limits).first<{ duplicate: number; used: number }>();
      if (state?.duplicate) return c.json({ error: 'duplicate', message: "You've already reported this section for that day. Delete it first to change it." }, 409);
      if ((state?.used ?? 0) >= MAX_REPORTS_PER_IP_PER_DAY) {
        return c.json({ error: 'quota', message: 'Daily report limit reached. Please try again tomorrow.' }, 429);
      }
      return null;
    };
    // Skip the SEPA lookup when the report would already be rejected.
    const preflight = await rejected();
    if (preflight) return preflight;

    // Keep the nearest level for display and use the slot's range for calibration.
    const station = found.station_no;
    let level: number | null = null;
    let range: ReturnType<typeof reportLevelRange> | null = null;
    const gauge = station ? await getGauge(env.DB, station) : null;
    if (gauge) {
      // If SEPA is down the report is still kept, just without a level (so it doesn't count towards a band).
      try {
        const history = await levelHistory(gauge.station_no, gauge.ts_id, 'P7D', c.executionCtx as ExecutionContext,
          (points) => retryReportLevels(env.DB, gauge.station_no, points), true);
        level = levelAt(history.points, when);
        range = reportLevelRange(history.points, when, now);
      } catch (e) {
        console.error('report level lookup failed', e);
      }
    }

    const id = crypto.randomUUID();
    const note = cleanNote(parsed.data.note);
    const withRange = range != null && await hasReportLevelRange(env.DB);
    const saved = await env.DB.prepare(
      `WITH limits AS (${checks})
       INSERT INTO reports (id, slug, station_no, paddled_at, level, verdict, note, device, ip_hash, created_at${withRange ? ', level_min, level_max' : ''})
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${withRange ? ', ?, ?' : ''} FROM limits
       WHERE duplicate = 0 AND used < ${MAX_REPORTS_PER_IP_PER_DAY}`,
    )
      .bind(...limits, id, slug, station, paddledAt, level, parsed.data.verdict, note, device, ipH, createdAt,
        ...(withRange ? [range!.min, range!.max] : []))
      .run();
    if (!saved.meta.changes) {
      return (await rejected()) ?? c.json({ error: 'rate', message: 'Please try again.' }, 409);
    }
    try {
      await recomputeBands(env.DB, slug);
    } catch (e) {
      console.error('report saved but band refresh failed', e);
    }
    const report: CommunityReport = {
      id, station_no: station, gauge_name: gauge?.name ?? null, paddled_at: paddledAt, level,
      verdict: parsed.data.verdict, note, created_at: createdAt, agrees: 0, disagrees: 0, my_vote: 0, mine: true,
    };
    return c.json({ report }, 201);
  });

  app.delete('/api/reports/:id', async (c) => {
    if (!communityEnabled(c.env)) return c.json(disabled, 503);
    const limited = await overLimit(c);
    if (limited) return limited;
    const device = await deviceOf(c.env, c.req.header('cookie'));
    const row = await c.env.DB.prepare('SELECT slug, device FROM reports WHERE id = ?').bind(c.req.param('id')).first<{ slug: string; device: string }>();
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (!device || row.device !== device) return c.json({ error: 'forbidden', message: 'You can only delete your own reports.' }, 403);
    await c.env.DB.prepare('DELETE FROM reports WHERE id = ?').bind(c.req.param('id')).run();
    try {
      await recomputeBands(c.env.DB, row.slug);
    } catch (e) {
      console.error('report deleted but band refresh failed', e);
    }
    return c.json({ ok: true });
  });

  app.post('/api/reports/:id/vote', async (c) => {
    if (!communityEnabled(c.env)) return c.json(disabled, 503);
    const device = await deviceOf(c.env, c.req.header('cookie'));
    if (!device) return c.json({ error: 'verify', message: 'Please complete the quick check first.' }, 401);
    const limited = await overLimit(c);
    if (limited) return limited;
    const parsed = VoteBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'bad_request', message: 'Invalid vote.' }, 400);
    const id = c.req.param('id');
    const row = await c.env.DB.prepare('SELECT slug, device FROM reports WHERE id = ? AND hidden = 0').bind(id).first<{ slug: string; device: string }>();
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (row.device === device) return c.json({ error: 'own', message: "You can't vote on your own report." }, 400);
    const voter = await ipHash(c.env.SESSION_SECRET!, clientIp(c));
    await (parsed.data.vote === 0
      ? c.env.DB.prepare('DELETE FROM report_votes WHERE report_id = ? AND device = ?').bind(id, device)
      : c.env.DB.prepare(
          `INSERT INTO report_votes (report_id, device, vote, created_at, ip_hash) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(report_id, device) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at, ip_hash = excluded.ip_hash`,
        ).bind(id, device, parsed.data.vote, new Date().toISOString(), voter)
    ).run();
    await recomputeBands(c.env.DB, row.slug);
    const report = await getReport(c.env.DB, id, device);
    return c.json({ report });
  });

  // Report an inappropriate note (the "report content" mechanism).
  app.post('/api/reports/:id/flag', async (c) => {
    if (!communityEnabled(c.env)) return c.json(disabled, 503);
    const device = await deviceOf(c.env, c.req.header('cookie'));
    if (!device) return c.json({ error: 'verify', message: 'Please complete the quick check first.' }, 401);
    const limited = await overLimit(c);
    if (limited) return limited;
    const id = c.req.param('id');
    const flagger = await ipHash(c.env.SESSION_SECRET!, clientIp(c));
    await c.env.DB.prepare('INSERT OR IGNORE INTO report_flags (report_id, device, created_at, ip_hash) SELECT id, ?, ?, ? FROM reports WHERE id = ?')
      .bind(device, new Date().toISOString(), flagger, id)
      .run();
    await c.env.DB.prepare(
      `UPDATE reports SET note_hidden = 1 WHERE id = ?
         AND (SELECT count(DISTINCT COALESCE(ip_hash, device)) FROM report_flags WHERE report_id = ?) >= ${NOTE_HIDDEN_AT}`,
    )
      .bind(id, id)
      .run();
    return c.json({ ok: true });
  });
}

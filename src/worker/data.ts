// D1 access: rows -> API objects, with statuses computed from the latest readings.

import { distanceKm } from '../shared/geo.ts';
import { parseJson } from '../shared/json.ts';
import { type StoredRecent, toRecentLevels } from '../shared/recent.ts';
import { type DurationCurve, pctForLevel } from '../shared/duration.ts';
import { gaugeTrend, isStale, linkRank, linkStatus, linkStatusRange, paddlerStep, runnableMax, typicalStatus, ukToday } from '../shared/status.ts';
import { damSchedule, releasingToday, sectionEbbs, sectionReleasingToday } from './schedules.ts';
import type {
  BandBasis,
  Confidence,
  Gauge,
  GaugeOutlook,
  GuideText,
  PaddlerLevels,
  PlacePoint,
  Relation,
  SectionDetail,
  SectionGaugeLink,
  SectionSummary,
  StatusBasis,
} from '../shared/types.ts';

interface GaugeRow {
  station_no: string;
  name: string;
  river: string | null;
  catchment: string | null;
  lat: number;
  lon: number;
  ts_id: string;
  typical_low: number | null;
  typical_high: number | null;
  level: number | null;
  level_at: string | null;
  level_hour_ago: number | null;
  duration_curve: string | null;
  outlook: string | null;
  trend_sepa: number | null;
  trend_sepa_at: string | null;
}

interface SectionRow {
  slug: string;
  name: string;
  river: string;
  section_name: string | null;
  region: string;
  grade_text: string;
  grade_min: number | null;
  grade_max: number | null;
  length_text: string | null;
  time_text: string | null;
  character: string | null;
  lat: number | null;
  lon: number | null;
  location_precision: 'grid' | 'approx' | null;
  put_in: string | null;
  take_out: string | null;
  ukrgb_url: string;
  source_updated: string | null;
  guide_text: string | null;
  source: 'guidebook' | 'wtw';
  release_note: string | null;
}

interface LinkRow {
  slug: string;
  station_no: string;
  relation: Relation;
  min_level: number | null;
  max_level: number | null;
  basis: BandBasis;
  confidence: Confidence;
  reason: string;
  levels: string | null;
  calibration_url: string | null;
}

/** Gauge columns needed for API objects (not the large forecast model / rain blobs). */
const GAUGE_COLUMNS =
  'station_no, name, river, catchment, lat, lon, ts_id, typical_low, typical_high, level, level_at, level_hour_ago, duration_curve, outlook, trend_sepa, trend_sepa_at';

const SUMMARY_COLUMNS =
  'slug, name, river, section_name, region, grade_text, grade_min, grade_max, lat, lon, location_precision';

export function toGauge(r: GaugeRow, now = Date.now()): Gauge {
  const stale = isStale(r.level_at, now);
  const curve = parseJson<DurationCurve>(r.duration_curve);
  return {
    station_no: r.station_no,
    name: r.name,
    river: r.river,
    catchment: r.catchment,
    lat: r.lat,
    lon: r.lon,
    level: r.level,
    level_at: r.level_at,
    trend: stale ? 'unknown' : gaugeTrend(r.level, r.level_hour_ago, r.level_at, r.trend_sepa, r.trend_sepa_at),
    typical_low: r.typical_low,
    typical_high: r.typical_high,
    typical_status: stale ? 'unknown' : typicalStatus(r.level, r.typical_low, r.typical_high),
    days_reached_pct: stale || r.level == null || !curve?.length ? null : pctForLevel(curve, r.level),
    stale,
    // Computed after each poll (worker/outlook.ts); ignored once the reading or the outlook is old.
    outlook: stale || r.level == null ? null : freshOutlook(parseJson<GaugeOutlook>(r.outlook), now),
  };
}

const OUTLOOK_MAX_AGE_MS = 2 * 3_600_000;
function freshOutlook(o: GaugeOutlook | null, now: number): GaugeOutlook | null {
  if (!o) return null;
  const issued = Date.parse(o.at);
  if (!Number.isFinite(issued) || issued > now || now - issued > OUTLOOK_MAX_AGE_MS) return null;
  const day = ukToday(new Date(issued));
  if (day !== ukToday(new Date(now))) return null;
  const midnight = Date.parse(day);
  return {
    ...o,
    tomorrow_date: new Date(midnight + 86_400_000).toISOString().slice(0, 10),
    day_after_date: new Date(midnight + 2 * 86_400_000).toISOString().slice(0, 10),
  };
}

export function toLink(l: LinkRow, gauge: Gauge): SectionGaugeLink {
  const levels = parseJson<PaddlerLevels>(l.levels);
  const tomorrow = gauge.outlook?.tomorrow?.level ?? null;
  return {
    station_no: l.station_no,
    relation: l.relation,
    min_level: l.min_level,
    max_level: runnableMax(l.min_level, l.max_level, levels),
    basis: l.basis,
    confidence: l.confidence,
    reason: l.reason,
    calibration_url: l.calibration_url ?? null,
    gauge,
    status: linkStatus(gauge.level, gauge.stale, l.min_level, l.max_level, levels),
    levels,
    step: paddlerStep(gauge.level, gauge.stale, levels),
    status_tomorrow: tomorrow == null ? null : linkStatus(tomorrow, false, l.min_level, l.max_level, levels),
    status_tomorrow_range: linkStatusRange(gauge.outlook?.tomorrow, l.min_level, l.max_level, levels),
    step_tomorrow: paddlerStep(tomorrow, false, levels),
  };
}

interface CommunityBandRow {
  slug: string;
  station_no: string;
  min_level: number | null;
  max_level: number | null;
  reports: number;
  people: number;
  confidence: Confidence;
}

/** Community-derived thresholds take over from estimates (never from a manual band). */
function withCommunity(l: LinkRow, band: CommunityBandRow | undefined): LinkRow {
  if (!band || l.basis === 'manual') return l;
  return {
    ...l,
    min_level: band.min_level,
    max_level: band.max_level,
    basis: 'community',
    confidence: band.confidence,
    reason: `Set from ${band.reports} paddler reports by ${band.people} people.`,
  };
}

async function communityBands(db: D1Database, slug?: string): Promise<Map<string, CommunityBandRow>> {
  const { results } = await (slug
    ? db.prepare('SELECT * FROM community_bands WHERE slug = ?').bind(slug)
    : db.prepare('SELECT * FROM community_bands')
  ).all<CommunityBandRow>();
  return new Map(results.map((b) => [`${b.slug}|${b.station_no}`, b]));
}

export function headline(links: SectionGaugeLink[]): {
  status: SectionSummary['status'];
  status_basis: StatusBasis;
  link: SectionGaugeLink | null;
} {
  const sorted = [...links].sort((a, b) => linkRank(a) - linkRank(b));
  const banded = sorted.find((l) => l.min_level != null || l.max_level != null);
  if (banded) {
    const basis: StatusBasis =
      banded.basis === 'manual' || banded.basis === 'community' || banded.basis === 'paddler' ? banded.basis : 'estimate';
    return { status: banded.status, status_basis: basis, link: banded };
  }
  const first = sorted[0] ?? null;
  return { status: 'unknown', status_basis: first ? 'typical' : 'none', link: first };
}

function summarise(
  s: Pick<SectionRow, keyof SectionSummary & keyof SectionRow>,
  links: SectionGaugeLink[],
  releaseToday: boolean,
  recent?: Map<string, StoredRecent>,
): SectionSummary {
  const h = headline(links);
  const g = h.link?.gauge;
  return {
    slug: s.slug,
    name: s.name,
    river: s.river,
    region: s.region,
    grade_text: s.grade_text,
    grade_min: s.grade_min,
    grade_max: s.grade_max,
    lat: s.lat,
    lon: s.lon,
    location_precision: s.location_precision,
    status: h.status,
    status_basis: h.status_basis,
    status_confidence: h.status_basis === 'typical' || h.status_basis === 'none' ? null : (h.link?.confidence ?? null),
    station_no: h.link?.station_no ?? null,
    gauge_name: h.link?.gauge.name ?? null,
    level: h.link?.gauge.level ?? null,
    level_at: h.link?.gauge.level_at ?? null,
    stale: h.link?.gauge.stale ?? false,
    trend: h.link?.gauge.trend ?? 'unknown',
    step: h.link?.step ?? null,
    release_today: releaseToday,
    outlook: h.link?.gauge.outlook?.direction ?? null,
    status_tomorrow: h.link?.status_tomorrow ?? null,
    status_tomorrow_range: h.link?.status_tomorrow_range ?? null,
    step_tomorrow: h.link?.step_tomorrow ?? null,
    recent: h.link && recent ? toRecentLevels(recent.get(h.link.station_no) ?? null) : null,
    min_level: h.link?.min_level ?? null,
    max_level: h.link?.max_level ?? null,
    ...(h.link?.min_level != null && h.link.max_level == null && g?.typical_status === 'above'
      ? { very_high_for_gauge: true }
      : {}),
    tomorrow: g?.outlook?.tomorrow ?? null,
    tomorrow_date: g?.outlook?.tomorrow_date,
  };
}

export async function listSections(db: D1Database): Promise<SectionSummary[]> {
  const [sections, links, gaugeRows, bands, releasing] = await Promise.all([
    db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM sections ORDER BY name`).all<SectionRow>(),
    db.prepare('SELECT * FROM section_gauges ORDER BY rowid').all<LinkRow>(),
    db.prepare(`SELECT ${GAUGE_COLUMNS}, recent FROM gauges`).all<GaugeRow & { recent: string | null }>(),
    communityBands(db),
    releasingToday(db),
  ]);
  const now = Date.now();
  const gauges = new Map<string, Gauge>();
  const recent = new Map<string, StoredRecent>();
  for (const r of gaugeRows.results) {
    gauges.set(r.station_no, toGauge(r, now));
    const v = parseJson<StoredRecent>(r.recent);
    if (v) recent.set(r.station_no, v);
  }
  const bySlug = new Map<string, SectionGaugeLink[]>();
  for (const l of links.results) {
    const g = gauges.get(l.station_no);
    if (!g) continue;
    const arr = bySlug.get(l.slug) ?? [];
    arr.push(toLink(withCommunity(l, bands.get(`${l.slug}|${l.station_no}`)), g));
    bySlug.set(l.slug, arr);
  }
  return sections.results.map((s) => summarise(s, bySlug.get(s.slug) ?? [], releasing.has(s.slug), recent));
}


export interface DetailWithGuide {
  detail: SectionDetail;
  guide: GuideText | null;
}

/** Section detail. `guide` is returned separately so callers decide whether it may leave the server. */
export async function getSection(db: D1Database, slug: string): Promise<DetailWithGuide | null> {
  const row = await db.prepare('SELECT * FROM sections WHERE slug = ?').bind(slug).first<SectionRow>();
  if (!row) return null;
  const today = ukToday();
  const point = row.lat != null && row.lon != null ? { lat: row.lat, lon: row.lon } : null;
  // Use a conservative box first, then measure the exact distance.
  const latRadius = 0.181;
  const lonRadius = point ? latRadius / Math.cos((Math.abs(point.lat) + latRadius) * Math.PI / 180) : 0;
  const linkedStations = 'SELECT station_no FROM section_gauges WHERE slug = ?';
  const candidates = point
    ? db.prepare(`SELECT ${GAUGE_COLUMNS} FROM gauges WHERE station_no IN (
        ${linkedStations} UNION SELECT station_no FROM gauges WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
      )`).bind(slug, point.lat - latRadius, point.lat + latRadius, point.lon - lonRadius, point.lon + lonRadius)
    : db.prepare(`SELECT ${GAUGE_COLUMNS} FROM gauges WHERE station_no IN (${linkedStations})`).bind(slug);
  const [links, gaugeRows, bands, releases, dams] = await Promise.all([
    db.prepare('SELECT * FROM section_gauges WHERE slug = ? ORDER BY rowid').bind(slug).all<LinkRow>(),
    candidates.all<GaugeRow>(),
    communityBands(db, slug),
    db.prepare('SELECT day FROM releases WHERE slug = ? AND day >= ? ORDER BY day LIMIT 12').bind(slug, today).all<{ day: string }>(),
    damSchedule(db, slug),
  ]);
  const now = Date.now();
  const gauges = new Map(gaugeRows.results.map((g) => [g.station_no, toGauge(g, now)]));
  const releasing = await sectionReleasingToday(db, slug, today, dams, releases.results[0]?.day === today);
  const ebbs = sectionEbbs(slug);
  // SEPA's schedule and the tide predictions replace Where's the Water's dates and note.
  const scheduled = !!dams || !!ebbs;
  const linked = links.results
    .flatMap((l) => {
      const g = gauges.get(l.station_no);
      return g ? [toLink(withCommunity(l, bands.get(`${l.slug}|${l.station_no}`)), g)] : [];
    })
    .sort((a, b) => linkRank(a) - linkRank(b));
  const linkedNos = new Set(linked.map((l) => l.station_no));
  const nearby = point
    ? [...gauges.values()]
        .filter((g) => !linkedNos.has(g.station_no))
        .map((g) => ({ g, km: distanceKm(point, g) }))
        .filter((x) => x.km <= 20)
        .sort((a, b) => a.km - b.km)
        .slice(0, 4)
        .map((x) => x.g)
    : [];

  const detail: SectionDetail = {
    ...summarise(row, linked, releasing),
    length_text: row.length_text,
    time_text: row.time_text,
    character: row.character,
    put_in: parseJson<PlacePoint>(row.put_in),
    take_out: parseJson<PlacePoint>(row.take_out),
    source_updated: row.source_updated,
    links: linked,
    nearby_gauges: nearby,
    source: row.source ?? 'guidebook',
    releases: scheduled ? [] : releases.results.map((r) => r.day),
    release_note: scheduled ? null : row.release_note,
    dam_schedule: dams,
    tide_ebbs: ebbs,
  };
  return { detail, guide: parseJson<GuideText>(row.guide_text) };
}

/** Match the four-decimal coordinates the river page sends, including its put-in fallback. */
export async function weatherPoint(db: D1Database, lat: number, lon: number): Promise<{ lat: number; lon: number } | null> {
  return db.prepare(`
    SELECT lat, lon FROM (
      SELECT lat, lon FROM gauges
      UNION ALL SELECT lat, lon FROM sections
      UNION ALL SELECT json_extract(CASE WHEN json_valid(put_in) THEN put_in END, '$.lat'),
                       json_extract(CASE WHEN json_valid(put_in) THEN put_in END, '$.lon')
      FROM sections WHERE lat IS NULL OR lon IS NULL
    )
    WHERE abs(lat - ?1) <= 0.0000500001 AND abs(lon - ?2) <= 0.0000500001
    LIMIT 1`).bind(Number(lat.toFixed(4)), Number(lon.toFixed(4))).first<{ lat: number; lon: number }>();
}

/**
 * The headline gauge's station (what community reports are recorded against), reading
 * only the section's own links and their gauges. Null when there is no such section.
 */
export async function headlineStation(db: D1Database, slug: string): Promise<{ station_no: string | null } | null> {
  const [exists, links, bands] = await Promise.all([
    db.prepare('SELECT 1 AS ok FROM sections WHERE slug = ?').bind(slug).first(),
    db.prepare('SELECT * FROM section_gauges WHERE slug = ? ORDER BY rowid').bind(slug).all<LinkRow>(),
    communityBands(db, slug),
  ]);
  if (!exists) return null;
  const nos = [...new Set(links.results.map((l) => l.station_no))];
  if (nos.length === 0) return { station_no: null };
  const { results } = await db
    .prepare(`SELECT ${GAUGE_COLUMNS} FROM gauges WHERE station_no IN (${nos.map(() => '?').join(', ')})`)
    .bind(...nos)
    .all<GaugeRow>();
  const now = Date.now();
  const gauges = new Map(results.map((r) => [r.station_no, toGauge(r, now)]));
  const linked = links.results.flatMap((l) => {
    const g = gauges.get(l.station_no);
    return g ? [toLink(withCommunity(l, bands.get(`${l.slug}|${l.station_no}`)), g)] : [];
  });
  return { station_no: headline(linked).link?.station_no ?? null };
}

export async function getGauge(db: D1Database, stationNo: string): Promise<(Gauge & { ts_id: string }) | null> {
  const r = await db.prepare(`SELECT ${GAUGE_COLUMNS} FROM gauges WHERE station_no = ?`).bind(stationNo).first<GaugeRow>();
  return r ? { ...toGauge(r), ts_id: r.ts_id } : null;
}

export async function searchGauges(db: D1Database, query: string, limit = 10): Promise<Gauge[]> {
  const like = `%${query.trim().replace(/[%_]/g, '')}%`;
  const { results } = await db
    .prepare(`SELECT ${GAUGE_COLUMNS} FROM gauges WHERE name LIKE ?1 OR river LIKE ?1 OR catchment LIKE ?1 ORDER BY name LIMIT ?2`)
    .bind(like, limit)
    .all<GaugeRow>();
  const now = Date.now();
  return results.map((r) => toGauge(r, now));
}

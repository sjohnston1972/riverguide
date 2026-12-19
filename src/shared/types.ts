// API contract shared by the Worker and the browser client.

import type { LoraEbb } from './tides.ts';

export type { LoraEbb };

export type SectionStatus = 'low' | 'runnable' | 'high' | 'unknown';
export type TypicalStatus = 'below' | 'typical' | 'above' | 'unknown';
export type Trend = 'rising' | 'falling' | 'steady' | 'unknown';
export type Confidence = 'high' | 'medium' | 'low';
export type Relation = 'on-section' | 'upstream' | 'downstream' | 'proxy';
/**
 * Where a section's paddling thresholds came from:
 * guide = metres stated in the guidebook; duration = guidebook wording mapped onto how often the gauge
 * reaches each level; typical-relative = wording mapped onto SEPA's typical range (gauges without a curve).
 */
export type BandBasis = 'guide' | 'duration' | 'typical-relative' | 'paddler' | 'community' | 'manual';
/** How the headline status was decided. */
export type StatusBasis = 'manual' | 'community' | 'paddler' | 'estimate' | 'typical' | 'none';

/** Paddler-set thresholds (metres) from Where's the Water: the level at which each step starts. */
export interface PaddlerLevels {
  scrape: number;
  low: number;
  medium: number;
  high: number;
  very_high: number;
  huge: number;
}
export type PaddlerStep = 'empty' | 'scrape' | 'low' | 'medium' | 'high' | 'very_high' | 'huge';

export interface Gauge {
  station_no: string;
  name: string;
  river: string | null;
  catchment: string | null;
  lat: number;
  lon: number;
  level: number | null;
  level_at: string | null;
  trend: Trend;
  /** SEPA median annual minimum / maximum level. */
  typical_low: number | null;
  typical_high: number | null;
  typical_status: TypicalStatus;
  /** Share of days (from three years of daily maxima) on which the current level is reached; null without a curve. */
  days_reached_pct: number | null;
  stale: boolean;
  /** Where the level is heading over the next two days; null without rain data or a current reading. */
  outlook: GaugeOutlook | null;
}

export interface LevelRange {
  level: number;
  lo: number;
  hi: number;
}

/** The status at the low and high ends of a likely range of levels. */
export interface StatusRange {
  lo: SectionStatus;
  hi: SectionStatus;
}

export interface GaugeOutlook {
  /** model: predicted from this gauge's fitted rain response; trend: only a direction from the trend and rain. */
  basis: 'model' | 'trend';
  direction: 'rise' | 'fall' | 'steady';
  /** Predicted daily peak tomorrow and the day after (model basis only). */
  tomorrow: LevelRange | null;
  day_after: LevelRange | null;
  tomorrow_date?: string;
  day_after_date?: string;
  /** Forecast rain at the gauge today (rest of day included) and tomorrow, mm. */
  rain_today_mm: number;
  rain_tomorrow_mm: number;
  /** When the outlook was computed (ISO). */
  at: string;
}

export interface SectionGaugeLink {
  station_no: string;
  relation: Relation;
  min_level: number | null;
  max_level: number | null;
  basis: BandBasis;
  confidence: Confidence;
  reason: string;
  /** Where's the Water's calibration graph for these paddler levels, when there is one. */
  calibration_url: string | null;
  gauge: Gauge;
  status: SectionStatus;
  /** Status and paddler step at the predicted level tomorrow (model outlook only). */
  status_tomorrow: SectionStatus | null;
  /** The status at each end of tomorrow's likely range; absent or null reads as "the same as status_tomorrow". */
  status_tomorrow_range?: StatusRange | null;
  step_tomorrow: PaddlerStep | null;
  /** Paddler level scale for this gauge, when Where's the Water has one. */
  levels: PaddlerLevels | null;
  /** Where the current reading sits on that scale. */
  step: PaddlerStep | null;
}

export interface SectionSummary {
  slug: string;
  name: string;
  river: string;
  region: string;
  grade_text: string;
  grade_min: number | null;
  grade_max: number | null;
  lat: number | null;
  lon: number | null;
  location_precision: 'grid' | 'approx' | null;
  status: SectionStatus;
  status_basis: StatusBasis;
  /** Confidence of the headline thresholds, when the status is an estimate or manual. */
  status_confidence: Confidence | null;
  /** Headline gauge reading, when one is linked. */
  station_no: string | null;
  gauge_name: string | null;
  level: number | null;
  level_at: string | null;
  stale: boolean;
  trend: Trend;
  /** Paddler scale step of the headline reading (e.g. "medium"), when available. */
  step: PaddlerStep | null;
  /** A scheduled dam release or tidal window falls today (UK date). */
  release_today: boolean;
  /** Headline gauge outlook: direction, and tomorrow's status where a model prediction exists. */
  outlook: 'rise' | 'fall' | 'steady' | null;
  status_tomorrow: SectionStatus | null;
  /** The status at each end of tomorrow's likely range; absent or null reads as "the same as status_tomorrow". */
  status_tomorrow_range?: StatusRange | null;
  step_tomorrow: PaddlerStep | null;
  /** For the list's sparkline: the headline gauge's last two days of hourly levels (list only; null on a section's own page). */
  recent: RecentLevels | null;
  /** The headline thresholds (the runnable band), when set. */
  min_level: number | null;
  max_level: number | null;
  /** A fresh headline reading above its typical range on a band with no upper limit. */
  very_high_for_gauge?: boolean;
  /** Tomorrow's predicted peak and likely range at the headline gauge (model outlook only). */
  tomorrow: LevelRange | null;
  tomorrow_date?: string;
}

/** Hourly levels from `start` (ISO, on the hour), oldest first; null where an hour has no reading. */
export interface RecentLevels {
  start: string;
  levels: Array<number | null>;
}

export interface PlacePoint {
  lat: number;
  lon: number;
  label: string;
  precision?: 'grid' | 'approx';
}

export interface GuideText {
  description: string;
  hazards: string;
  access: string;
  water_level: string;
  other: string;
}

export interface SectionDetail extends SectionSummary {
  length_text: string | null;
  time_text: string | null;
  character: string | null;
  put_in: PlacePoint | null;
  take_out: PlacePoint | null;
  source_updated: string | null;
  links: SectionGaugeLink[];
  nearby_gauges: Gauge[];
  /** 'wtw' when the section itself comes from Where's the Water. */
  source: 'guidebook' | 'wtw';
  /** Upcoming scheduled release days (YYYY-MM-DD, UK), soonest first (Where's the Water; used where SEPA has no schedule). */
  releases: string[];
  release_note: string | null;
  /** Hydro dam releases from SEPA's freshet schedule, when the section is below a scheduled dam. */
  dam_schedule: DamSchedule | null;
  /** Falls of Lora only: predicted working ebbs for the next fortnight. */
  tide_ebbs: LoraEbb[] | null;
  /** Only present when the site is configured to show full guide text. */
  guide?: GuideText;
}

export interface LevelPoint {
  t: string;
  v: number;
}

export interface LevelHistory {
  station_no: string;
  period: string;
  points: LevelPoint[];
  /** SEPA couldn't provide fresh readings: these are the last ones we had (or none). */
  unavailable?: boolean;
}

/** Hourly rain at a gauge (Open-Meteo), from the start of a history period to the end of the day after tomorrow. */
export interface RainSeries {
  station_no: string;
  period: string;
  /** The first hour (UTC); each value is the rain in the hour starting there, then one hour on. */
  start: string;
  mm: number[];
}

export interface WeatherHour {
  time: string;
  temp_c: number;
  rain_mm: number;
  wind_kmh: number;
}

/** WMO weather code (Open-Meteo): 0 clear, 1-3 cloud, 45/48 fog, 51-57 drizzle, 61-67 rain, 71-77 snow, 80-86 showers, 95-99 thunder. */
export interface WeatherNow {
  temp_c: number;
  code: number;
  is_day: boolean;
  wind_kmh: number;
}

/** One UK day: its sky (the most severe hour), high and low, and total rain. */
export interface WeatherDay {
  date: string;
  code: number;
  max_c: number;
  min_c: number;
  rain_mm: number;
}

export interface Weather {
  lat: number;
  lon: number;
  rain_past_24h_mm: number;
  rain_next_24h_mm: number;
  rain_next_48h_mm: number;
  hours: WeatherHour[];
  /** The current hour. */
  now?: WeatherNow | null;
  /** Today, tomorrow and the day after (UK days). */
  days?: WeatherDay[];
}

/** How tomorrow's outlook, as shown, has done lately (worker/learning.ts, for the About page). */
export interface OutlookAccuracy {
  /** Days covered (the most recent checked ones). */
  days: number;
  /** Outlooks with numbers checked against the peak that followed. */
  checked: number;
  /** Share (0-1) whose peak landed inside the likely range. */
  inside: number;
  /** Median miss of the predicted peak (m). */
  median_miss: number;
  /** Share (0-1) closer than "the same as the level when the outlook was made". */
  beat_same: number;
  at: string;
}

/** How a set of forecasts did against what the rivers did (shared/accuracy.ts). Metres and shares (0-1). */
export interface AccuracyStats {
  /** Forecasts checked. */
  n: number;
  /** Median size of the miss. */
  miss: number;
  /** Median of forecast minus actual: positive when the forecast tends to be too high. */
  bias: number;
  /** Shares more than 10 cm too high, within 10 cm, and more than 10 cm too low. */
  high: number;
  close: number;
  low: number;
  /** Share where the river landed inside the likely range. */
  inside: number;
  /** Share closer than "the same as when the forecast was made". */
  beat_same: number;
}

/** What a forecast is checked against: the level at 10:00 UK time, or the day's peak (what the model predicts). */
export type AccuracyTarget = 'ten' | 'peak';
/** How far ahead: the next day (t1) or the day after (t2). */
export type AccuracyLead = 't1' | 't2';
export type ByLeadAndTarget<T> = Record<AccuracyLead, Record<AccuracyTarget, T>>;

/** The Accuracy page (worker/accuracy.ts). */
export interface ForecastAccuracy {
  at: string;
  /** Days the totals and gauges cover, ending yesterday (the day the forecast was for). */
  days: number;
  totals: ByLeadAndTarget<AccuracyStats | null>;
  /**
   * Each day, oldest first, over a longer stretch than the totals: the typical miss across all gauges,
   * and what it would have been for "the same as when the forecast was made" (so a wet day reads as one).
   */
  daily: Array<{ day: string; miss: ByLeadAndTarget<number | null>; same: ByLeadAndTarget<number | null> }>;
  /** Days from which a changed forecasting method made the next-day forecasts. */
  method_changes: string[];
  gauges: Array<{ station_no: string; name: string; river: string | null } & ByLeadAndTarget<Pick<AccuracyStats, 'n' | 'miss' | 'bias'> | null>>;
}

/** One gauge, day by day: what was forecast for each day and what happened (Accuracy page). */
export interface GaugeAccuracy {
  station_no: string;
  name: string;
  river: string | null;
  days: Array<{ day: string; t1: LevelRange | null; t2: LevelRange | null; ten: number | null; peak: number | null }>;
}

export interface PublicConfig {
  turnstile_site_key: string | null;
  chat_enabled: boolean;
  community_enabled: boolean;
  feedback_enabled: boolean;
  show_full_guide_text: boolean;
}

// ---- Community level reports ----

export type Verdict = 'too_low' | 'scrapy' | 'good' | 'pushy' | 'too_high';

export interface CommunityReport {
  id: string;
  station_no: string | null;
  gauge_name: string | null;
  paddled_at: string;
  level: number | null;
  verdict: Verdict;
  /** Null when there is no note or it was hidden after flags. */
  note: string | null;
  created_at: string;
  agrees: number;
  disagrees: number;
  /** This device's vote: 1, -1 or 0. */
  my_vote: number;
  mine: boolean;
}

export interface CommunityBandInfo {
  station_no: string;
  min_level: number | null;
  max_level: number | null;
  reports: number;
  people: number;
  confidence: Confidence;
}

export interface CommunityReports {
  reports: CommunityReport[];
  band: CommunityBandInfo | null;
  /** Evidence so far towards a community band, and what is required. */
  progress: { reports: number; people: number; days: number; need: { reports: number; people: number; days: number } };
  /** Whether this device has passed the bot check (it can then report and vote). */
  verified: boolean;
  enabled: boolean;
}

export interface NewReport {
  verdict: Verdict;
  /** ISO time the section was paddled; within the last 7 days. */
  paddled_at: string;
  note?: string;
}

// ---- Chat (POST /api/chat, Server-Sent Events) ----

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatTurn[];
  /** Section the user is looking at, if any. */
  context_slug?: string;
}

export type ChatCard =
  | { kind: 'section'; slug: string }
  | { kind: 'graph'; station_no: string; period: string; label: string };

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'status'; label: string }
  | { type: 'card'; card: ChatCard }
  | { type: 'error'; message: string }
  | { type: 'done' };


export interface DamRelease {
  /** UK local time, "YYYY-MM-DDTHH:MM". */
  start: string;
  end: string;
  hours: number;
  volume_m3: number;
  /** Average flow added by the release, m³/s. */
  cumecs: number;
}

export interface DamSchedule {
  key: string;
  river: string;
  dam: string;
  /** Section-specific note, e.g. distance from the dam. */
  note: string | null;
  /** The volume includes the river's compensation flow (otherwise it is on top of it). */
  includes_compensation: boolean;
  /** Upcoming and running releases, soonest first. */
  releases: DamRelease[];
}

export interface ReleasesOverview {
  dams: Array<DamSchedule & { sections: Array<{ slug: string; name: string; grade_text: string }> }>;
  source_url: string;
}

export interface LoraOverview {
  ebbs: LoraEbb[];
  /** UK date range (YYYY-MM-DD) covered by this forecast. */
  from: string;
  to: string;
  /** Working ebbs earlier today (UK) that have already finished. */
  earlier_today: LoraEbb[];
  /** Tide-table range thresholds, metres. */
  min_range: number;
  big_range: number;
  station: string;
}

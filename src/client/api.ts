// Typed fetch helpers for the Worker API, with small in-memory caches.

import type {
  CommunityReport,
  CommunityReports,
  ForecastAccuracy,
  GaugeAccuracy,
  LevelHistory,
  LoraOverview,
  NewReport,
  OutlookAccuracy,
  PublicConfig,
  RainSeries,
  ReleasesOverview,
  SectionDetail,
  SectionSummary,
  Weather,
} from '../shared/types.ts';
import type { NewFeedback } from '../shared/feedback.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function errorFrom(res: Response): Promise<ApiError> {
  let code: string | undefined;
  let message = `Request failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    code = body.error;
    message = body.message || body.error || message;
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, message, code);
}

/** URLs whose last response came from the service worker's saved copy (no or very slow connection). */
const offlineUrls = new Set<string>();
/** True when the latest section list is the copy saved on this phone, not a fresh one. */
export const sectionsOffline = () => offlineUrls.has('/api/sections');
/** The same for one river's page. */
export const sectionOffline = (slug: string) => offlineUrls.has(`/api/sections/${encodeURIComponent(slug)}`);

async function getJson<T>(url: string, signal?: AbortSignal, cache: RequestCache = 'default'): Promise<T> {
  const res = await fetch(url, { signal, cache, headers: { accept: 'application/json' } });
  if (!res.ok) throw await errorFrom(res);
  if (res.headers.get('x-rg-offline')) offlineUrls.add(url);
  else offlineUrls.delete(url);
  return (await res.json()) as T;
}

async function send<T>(method: 'POST' | 'DELETE', url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as T;
}

interface Cached<T> {
  at: number;
  p: Promise<T>;
}

/** A memoised loader; `.invalidate()` makes the next call fetch again without fetching now. */
function cached<T>(ttlMs: number, load: () => Promise<T>): ((force?: boolean) => Promise<T>) & { invalidate(): void } {
  let c: Cached<T> | null = null;
  const get = (force = false) => {
    if (!force && c && Date.now() - c.at < ttlMs) return c.p;
    const p = load();
    c = { at: Date.now(), p };
    p.catch(() => {
      if (c?.p === p) c = null;
    });
    return p;
  };
  return Object.assign(get, { invalidate: () => void (c = null) });
}

const detailCache = new Map<string, Cached<SectionDetail>>();

const GRAPH_TTL_MS = 60_000;
const GRAPH_CACHE_MAX = 30;
const historyCache = new Map<string, { at: number; value: LevelHistory }>();
const rainCache = new Map<string, { at: number; value: RainSeries }>();

// Store successful results only so a page's abort signal never cancels another caller's request.
async function graphData<T>(cache: Map<string, { at: number; value: T }>, url: string, signal?: AbortSignal, save = (_value: T) => true): Promise<T> {
  signal?.throwIfAborted();
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < GRAPH_TTL_MS) return hit.value;
  const value = await getJson<T>(url, signal);
  if (save(value)) {
    cache.delete(url);
    cache.set(url, { at: Date.now(), value });
    if (cache.size > GRAPH_CACHE_MAX) cache.delete(cache.keys().next().value!);
  }
  return value;
}

export const api = {
  config: cached<PublicConfig>(Infinity, () => getJson('/api/config')),
  // The list page refreshes itself every few minutes; anything that changes a status invalidates this.
  sections: cached<SectionSummary[]>(5 * 60_000, () => getJson('/api/sections')),
  releases: cached<ReleasesOverview>(5 * 60_000, () => getJson('/api/releases')),
  lora: cached<LoraOverview>(15 * 60_000, () => getJson('/api/tides/lora')),
  // Worked out once a day.
  outlookAccuracy: cached<OutlookAccuracy>(60 * 60_000, () => getJson('/api/outlook/accuracy')),
  forecastAccuracy: cached<ForecastAccuracy>(30 * 60_000, () => getJson('/api/accuracy')),
  gaugeAccuracy: (stationNo: string): Promise<GaugeAccuracy> => getJson(`/api/accuracy/${encodeURIComponent(stationNo)}`),

  section(slug: string, force = false): Promise<SectionDetail> {
    const hit = detailCache.get(slug);
    if (!force && hit && Date.now() - hit.at < 60_000) return hit.p;
    const p = getJson<SectionDetail>(`/api/sections/${encodeURIComponent(slug)}`, undefined, force ? 'no-cache' : 'default');
    detailCache.set(slug, { at: Date.now(), p });
    p.catch(() => detailCache.delete(slug));
    return p;
  },

  history(stationNo: string, period: string, signal?: AbortSignal): Promise<LevelHistory> {
    return graphData(historyCache, `/api/gauges/${encodeURIComponent(stationNo)}/history?period=${encodeURIComponent(period)}`, signal, (h) => !h.unavailable);
  },
  rain(stationNo: string, period: string, signal?: AbortSignal): Promise<RainSeries> {
    return graphData(rainCache, `/api/gauges/${encodeURIComponent(stationNo)}/rain?period=${encodeURIComponent(period)}`, signal);
  },

  reports(slug: string, signal?: AbortSignal): Promise<CommunityReports> {
    return getJson(`/api/sections/${encodeURIComponent(slug)}/reports`, signal, 'no-store');
  },

  verifyDevice(token: string | null): Promise<{ ok: true }> {
    return send('POST', '/api/community/verify', token ? { token } : {});
  },

  submitReport(slug: string, report: NewReport): Promise<{ report: CommunityReport }> {
    return send('POST', `/api/sections/${encodeURIComponent(slug)}/reports`, report);
  },

  vote(id: string, vote: 1 | -1 | 0): Promise<{ report: CommunityReport }> {
    return send('POST', `/api/reports/${encodeURIComponent(id)}/vote`, { vote });
  },

  flag(id: string): Promise<{ ok: true }> {
    return send('POST', `/api/reports/${encodeURIComponent(id)}/flag`, {});
  },

  deleteReport(id: string): Promise<{ ok: true }> {
    return send('DELETE', `/api/reports/${encodeURIComponent(id)}`);
  },

  sendFeedback(feedback: NewFeedback): Promise<{ ok: true }> {
    return send('POST', '/api/feedback', feedback);
  },

  weather(lat: number, lon: number, signal?: AbortSignal): Promise<Weather> {
    return getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, signal);
  },
};

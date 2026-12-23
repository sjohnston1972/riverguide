// Home page: rivers list with filters, and the same filters on a map (/map).

import type { SectionSummary } from '../../shared/types.ts';
import { ukToday } from '../../shared/status.ts';
import { api, sectionsOffline } from '../api.ts';
import { errorBox, estimateMark, isEstimatedBasis, levelWithTrend, skeletonLines, statusPill, tomorrowTag, unknownReason, veryHighForGaugeTag } from '../components.ts';
import { clear, h, icon } from '../dom.ts';
import {
  activeFilterCount,
  applyFilters,
  DEFAULT_FILTERS,
  type Filters,
  filtersFromQuery,
  filtersToQuery,
  REGIONS,
  setLastListHref,
  type SortKey,
  type StatusFilter,
} from '../filters.ts';
import { FAVOURITES_EVENT, favButton, favourites, setFavouriteName, syncFavouriteButton } from '../favourites.ts';
import { summaryNow, updatesStoppedAt } from '../freshness.ts';
import { ICONS } from '../icons.ts';
import { clockDate, gradeLabel, STEP_LABEL } from '../labels.ts';
import type { AppCtx, Page } from '../main.ts';
import type { SectionsMap } from '../mapview.ts';
import { replaceUrl, type Route } from '../router.ts';
import { sparkline } from '../sparkline.ts';

type View = 'list' | 'map';
const REFRESH_MS = 5 * 60_000;
/** The desktop layout, with the filters in a sidebar (styles.css, min-width 900px). */
const WIDE = window.matchMedia('(min-width: 900px)');

/** Favourites are shown by default once this device has any. */
const favDefault = () => favourites().size > 0;

export function mountList(container: HTMLElement, route: Route, ctx: AppCtx): Page {
  let filters: Filters = filtersFromQuery(route.search, favDefault());
  let view: View = route.name === 'map' ? 'map' : 'list';
  /** Where each view was scrolled to when the other was last shown. */
  const viewScroll: Record<View, number> = { list: 0, map: 0 };
  let sections: SectionSummary[] | null = null;
  let loadError: string | null = null;
  /** A background refresh failed: the list still shows the last levels, and says so. */
  let refreshFailed = false;
  /** When the levels last arrived, for reloading as soon as the app is looked at again. */
  let loadedAt = 0;
  const rows = new Map<string, ReturnType<typeof row>>();
  let map: SectionsMap | null = null;
  let mapLoading: Promise<void> | null = null;
  let destroyed = false;

  // ---- Controls ----
  // The page heading is for screen readers; the list speaks for itself. The line under it only
  // appears when the levels couldn't be refreshed or SEPA's gauges have stopped updating.
  const headline = h('h1', { class: 'visually-hidden' }, 'Scottish river levels');
  const sub = h('p', { class: 'headline-sub headline-sub-warn', hidden: true });

  const search = h('input', {
    type: 'search',
    class: 'search-input',
    placeholder: 'Search rivers or sections',
    'aria-label': 'Search rivers or sections',
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
  });
  let searchTimer: number | undefined;
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      filters = { ...filters, q: search.value };
      changed();
    }, 120);
  });

  // Running now and On the rise live in the filter panel; Favourites stays by the search box.
  const runningNow = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, h('span', { class: 'chip-dot', 'aria-hidden': 'true' }), 'Running now');
  runningNow.addEventListener('click', () => {
    filters = { ...filters, status: filters.status === 'runnable' ? 'any' : 'runnable' };
    changed();
  });

  // Its own filter, alongside the status: with Running now it means runnable on both days.
  const runningTomorrow = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, h('span', { class: 'chip-dot chip-dot-tomorrow', 'aria-hidden': 'true' }), 'Running tomorrow');
  runningTomorrow.addEventListener('click', () => {
    filters = { ...filters, tomorrow: !filters.tomorrow };
    changed();
  });

  const favChip = h('button', { type: 'button', class: 'chip fav-chip', 'aria-pressed': 'false', title: 'Favourites' }, icon(ICONS.star), h('span', { class: 'fav-chip-label' }, 'Favourites'));
  favChip.addEventListener('click', () => {
    filters = { ...filters, fav: !filters.fav };
    changed();
  });

  const riseChip = h('button', { type: 'button', class: 'chip rise-chip', 'aria-pressed': 'false' }, h('span', { class: 'rise-arrow', 'aria-hidden': 'true' }, '↑'), 'On the rise');
  riseChip.addEventListener('click', () => {
    filters = { ...filters, rise: !filters.rise };
    changed();
  });

  const filterToggle = h('button', { type: 'button', class: 'chip chip-ghost filter-toggle', 'aria-expanded': 'false', 'aria-controls': 'filter-panel' }, icon(ICONS.sliders), h('span', { class: 'filter-toggle-text' }, 'Filters'));

  const select = (label: string, options: [string, string][], onChange: (v: string) => void) => {
    const sel = h('select', { class: 'select' }, options.map(([v, t]) => h('option', { value: v }, t)));
    sel.addEventListener('change', () => onChange(sel.value));
    return { sel, field: h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), sel) };
  };
  const gradeOpts: [string, string][] = [1, 2, 3, 4, 5, 6].map((g) => [String(g), String(g)]);

  const region = select('Region', [['', 'All regions'], ...REGIONS.map((r): [string, string] => [r, r])], (v) => {
    filters = { ...filters, region: v };
    changed();
  });
  const gmin = select('Grade from', gradeOpts, (v) => {
    const n = Number(v);
    filters = { ...filters, gmin: n, gmax: Math.max(n, filters.gmax) };
    changed();
  });
  const gmax = select('Grade to', gradeOpts, (v) => {
    const n = Number(v);
    filters = { ...filters, gmax: n, gmin: Math.min(n, filters.gmin) };
    changed();
  });
  const status = select(
    'Status',
    [
      ['any', 'Any status'],
      ['runnable', 'Runnable'],
      ['low', 'Low'],
      ['high', 'High'],
      ['unknown', 'Unknown'],
    ],
    (v) => {
      filters = { ...filters, status: v as StatusFilter };
      changed();
    },
  );
  const sort = select(
    'Sort',
    [
      ['status', 'Runnable first'],
      ['name', 'Name A to Z'],
    ],
    (v) => {
      filters = { ...filters, sort: v as SortKey };
      changed();
    },
  );
  const clearBtn = h('button', { type: 'button', class: 'btn btn-quiet clear-filters' }, 'Clear filters');
  const doneBtn = h('button', { type: 'button', class: 'btn btn-primary filter-done' }, 'Done');
  clearBtn.addEventListener('click', () => {
    filters = { ...DEFAULT_FILTERS, q: filters.q, sort: filters.sort, fav: filters.fav };
    changed();
  });

  const panel = h(
    'div',
    { class: 'filter-panel', id: 'filter-panel' },
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Show'), h('div', { class: 'chip-row' }, runningNow, runningTomorrow, riseChip)),
    region.field,
    h('div', { class: 'field-pair' }, gmin.field, gmax.field),
    status.field,
    sort.field,
    h('div', { class: 'filter-actions' }, clearBtn, doneBtn),
  );
  const setPanel = (open: boolean) => {
    panel.classList.toggle('open', open);
    filterToggle.setAttribute('aria-expanded', String(open));
  };
  filterToggle.addEventListener('click', () => setPanel(!panel.classList.contains('open')));
  // Done (phones and tablets; on desktop the panel is always shown) and Escape close it.
  doneBtn.addEventListener('click', () => {
    setPanel(false);
    filterToggle.focus({ preventScroll: true });
    filterToggle.scrollIntoView({ block: 'nearest' });
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || WIDE.matches) return;
    setPanel(false);
    filterToggle.focus();
  });

  const listLink = h('a', { class: 'seg', href: '/' }, icon(ICONS.list), 'List');
  const mapLink = h('a', { class: 'seg', href: '/map' }, icon(ICONS.map), 'Map');
  const resultCount = h('p', { class: 'result-count', 'aria-live': 'polite' });
  const viewNav = h('nav', { class: 'segmented view-toggle', 'aria-label': 'View' }, listLink, mapLink);
  const quickRow = h('div', { class: 'quick-row' }, favChip, filterToggle);
  const resultsBar = h('div', { class: 'results-bar' }, resultCount);
  // List / Map sits on the Favourites and Filters line, except beside the desktop sidebar,
  // which is too narrow for all three: there it heads the results.
  const placeViewNav = () => (WIDE.matches ? resultsBar : quickRow).append(viewNav);
  placeViewNav();
  WIDE.addEventListener('change', placeViewNav);

  const listBody = h('div', { class: 'list-body' });
  const list = h('ul', { class: 'river-list' });
  const mapBody = h('div', { class: 'map-body', hidden: true });
  const mapEl = h('div', { class: 'map-canvas', role: 'region', 'aria-label': 'Map of river sections' });
  mapBody.append(mapEl);

  container.append(
    h(
      'div',
      { class: 'wrap list-page' },
      h('section', { class: 'overview' }, headline, sub),
      h(
        'div',
        { class: 'list-layout' },
        h(
          'aside',
          { class: 'filters', 'aria-label': 'Search and filters' },
          h('div', { class: 'search-wrap' }, icon(ICONS.search, 'icon search-icon'), search),
          quickRow,
          panel,
        ),
        h('section', { class: 'results', 'aria-label': 'River sections' }, resultsBar, listBody, mapBody),
      ),
    ),
  );

  // ---- Rendering ----
  function syncControls(): void {
    if (document.activeElement !== search) search.value = filters.q;
    region.sel.value = filters.region;
    gmin.sel.value = String(filters.gmin);
    gmax.sel.value = String(filters.gmax);
    status.sel.value = filters.status;
    sort.sel.value = filters.sort;
    runningNow.setAttribute('aria-pressed', String(filters.status === 'runnable'));
    runningTomorrow.setAttribute('aria-pressed', String(filters.tomorrow));
    favChip.setAttribute('aria-pressed', String(filters.fav));
    riseChip.setAttribute('aria-pressed', String(filters.rise));
    const n = activeFilterCount(filters);
    filterToggle.querySelector('.filter-toggle-text')!.textContent = n ? `Filters (${n})` : 'Filters';
    clearBtn.hidden = n === 0;
    const qs = filtersToQuery(filters, favDefault());
    setLastListHref(`${view === 'map' ? '/map' : '/'}${qs}`);
    listLink.href = `/${qs}`;
    mapLink.href = `/map${qs}`;
    if (view === 'list') listLink.setAttribute('aria-current', 'page');
    else listLink.removeAttribute('aria-current');
    if (view === 'map') mapLink.setAttribute('aria-current', 'page');
    else mapLink.removeAttribute('aria-current');
  }

  function changed(): void {
    replaceUrl(`${view === 'map' ? '/map' : '/'}${filtersToQuery(filters, favDefault())}`);
    syncControls();
    renderResults();
  }

  function renderResults(quiet = false): void {
    listBody.hidden = view !== 'list';
    mapBody.hidden = view !== 'map';
    ctx.setTitle(view === 'map' ? 'Map' : null);

    if (loadError) {
      resultCount.textContent = '';
      clear(listBody);
      listBody.hidden = false;
      mapBody.hidden = true;
      listBody.append(errorBox(`Couldn't load river levels. ${loadError}`, () => load(true)));
      return;
    }
    if (!sections) {
      clear(listBody);
      listBody.append(skeletonLines(8));
      return;
    }

    const { shown } = applyFilters(sections, filters, favourites());
    // How old the levels are, from the newest reading (not the poll schedule). A saved copy's readings may all be old.
    const newest = sections.reduce<string | null>((m, s) => (s.level_at && (!m || s.level_at > m) ? s.level_at : m), null);
    const noSignal = sectionsOffline();
    const stoppedAt = noSignal || refreshFailed ? null : updatesStoppedAt(sections);
    const from = stoppedAt ?? newest;
    sub.hidden = !(refreshFailed || noSignal || stoppedAt);
    sub.textContent = `${noSignal ? 'No connection' : stoppedAt ? "SEPA's gauges aren't updating just now" : "Couldn't refresh the levels"}${from ? `; showing levels from ${clockDate(from)}` : ''}.`;
    resultCount.textContent = shown.length === sections.length ? `${shown.length} sections` : `Showing ${shown.length} of ${sections.length} sections`;

    if (view === 'list') renderList(shown);
    else void renderMap(shown, quiet);
  }

  function renderList(shown: SectionSummary[]): void {
    if (!shown.length) clear(listBody);
    if (!shown.length && filters.fav && !favourites().size) {
      listBody.append(
        h(
          'div',
          { class: 'empty' },
          h('p', null, 'No favourites yet. Tap the star on a river to add it here. Favourites are saved on this device.'),
          h('button', { type: 'button', class: 'btn', onclick: () => { filters = { ...filters, fav: false }; changed(); } }, 'Show all rivers'),
        ),
      );
      return;
    }
    if (!shown.length) {
      listBody.append(
        h(
          'div',
          { class: 'empty' },
          h(
            'p',
            null,
            !sections!.length
              ? 'No river sections yet. Check back soon.'
              : filters.rise && activeFilterCount(filters) === 1 && !filters.q && !filters.fav
                ? 'No rivers are rising or expected to rise right now.'
                : filters.tomorrow
                  ? activeFilterCount(filters) === 1 && !filters.q && !filters.fav
                    ? 'No rivers are expected to be running tomorrow.'
                    : 'No rivers expected to be running tomorrow match these filters.'
                  : 'No sections match these filters.',
          ),
          sections!.length ? h('button', { type: 'button', class: 'btn', onclick: () => { filters = { ...DEFAULT_FILTERS, sort: filters.sort }; changed(); } }, 'Show all rivers') : null,
        ),
      );
      return;
    }
    if (list.parentElement !== listBody) listBody.replaceChildren(list);
    const focus = document.activeElement;
    const visible = new Set(shown.map((s) => s.slug));
    for (const [slug, item] of rows) {
      if (!visible.has(slug)) item.li.remove();
    }
    let next = list.firstElementChild;
    const today = ukToday();
    for (const s of shown) {
      let item = rows.get(s.slug);
      if (!item) rows.set(s.slug, (item = row(s.slug)));
      item.update(s, today);
      if (item.li !== next) list.insertBefore(item.li, next);
      next = item.li.nextElementSibling;
    }
    // Moving a row to its new sort position can blur its link or star.
    if (focus instanceof HTMLElement && list.contains(focus) && document.activeElement !== focus) {
      focus.focus({ preventScroll: true });
    }
  }

  async function renderMap(shown: SectionSummary[], quiet = false): Promise<void> {
    if (!map) {
      if (!mapLoading) {
        mapEl.replaceChildren(h('p', { class: 'muted map-loading' }, 'Loading map'));
        mapLoading = import('../mapview.ts')
          .then((m) => {
            if (destroyed) return;
            mapEl.replaceChildren();
            map = m.createSectionsMap(mapEl);
          })
          .catch(() => {
            mapLoading = null;
            if (destroyed) return;
            mapEl.replaceChildren(errorBox("Couldn't load the map.", () => void renderMap(applyFilters(sections ?? [], filters, favourites()).shown)));
          });
      }
      await mapLoading;
      const loaded = map as SectionsMap | null; // reassigned in the promise above
      if (!loaded || destroyed || view !== 'map') return;
      // Filters may have changed while loading.
      loaded.setSections(applyFilters(sections ?? [], filters, favourites()).shown);
      return;
    }
    if (!quiet) map.show();
    map.setSections(shown, quiet);
  }

  async function load(force = false, quiet = false): Promise<void> {
    loadError = null;
    if (force && !quiet) {
      sections = null;
      renderResults();
    }
    try {
      const data = await api.sections(force);
      if (destroyed) return;
      // A saved copy (no signal) can be hours old: what was current when it was saved may not be now.
      sections = data.map((s) => summaryNow(s));
      const slugs = new Set(sections.map((s) => s.slug));
      for (const [slug, item] of rows) {
        if (!slugs.has(slug)) {
          item.li.remove();
          rows.delete(slug);
        }
      }
      loadedAt = Date.now();
      refreshFailed = false;
    } catch (e) {
      if (destroyed) return;
      if (!sections) loadError = e instanceof Error ? e.message : 'Network error.';
      else {
        refreshFailed = true;
        // Still showing the last levels, and they keep ageing.
        sections = sections.map((s) => summaryNow(s));
      }
    }
    renderResults(quiet);
  }

  syncControls();
  renderResults();
  void load();
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void load(true, true);
  }, REFRESH_MS);
  // Back in view (a tab switched to, the installed app reopened): timers don't run while hidden, so
  // don't wait for the next one when the levels are already old.
  const onWake = () => {
    if (document.visibilityState === 'visible' && sections && Date.now() - loadedAt >= REFRESH_MS) void load(true, true);
  };
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('pageshow', onWake);
  // Starring in the list (or another tab) changes what the favourites filter shows,
  // and starring the first or unstarring the last flips the personal default.
  const onFavourites = () => {
    for (const [slug, item] of rows) syncFavouriteButton(item.star, slug);
    replaceUrl(`${view === 'map' ? '/map' : '/'}${filtersToQuery(filters, favDefault())}`);
    syncControls();
    if (filters.fav) renderResults();
  };
  document.addEventListener(FAVOURITES_EVENT, onFavourites);

  return {
    update(r: Route) {
      if (r.name !== 'list' && r.name !== 'map') return false;
      filters = filtersFromQuery(r.search, favDefault());
      const was = view;
      view = r.name === 'map' ? 'map' : 'list';
      // Each view keeps its own place: back to the list lands where it was left, not where the map was.
      if (view !== was) viewScroll[was] = window.scrollY;
      syncControls();
      renderResults();
      if (view !== was) window.scrollTo(0, viewScroll[view]);
      return true;
    },
    destroy() {
      destroyed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('pageshow', onWake);
      document.removeEventListener(FAVOURITES_EVENT, onFavourites);
      window.clearTimeout(searchTimer);
      WIDE.removeEventListener('change', placeViewNav);
      map?.destroy();
    },
  };
}

/** The level with the gauge's last two days and tomorrow's outlook drawn small in front of it. */
function withSparkline(lvl: HTMLSpanElement, s: SectionSummary): HTMLSpanElement {
  const spark = sparkline(s);
  if (spark) lvl.prepend(spark);
  return lvl;
}

function row(slug: string) {
  const name = h('span', { class: 'row-name' });
  const meta = h('span', { class: 'row-meta' });
  const status = h('span', { class: 'row-status' });
  // Its own line; on phones the line is kept even when empty, so rows line up.
  const tomorrow = h('span', { class: 'row-tomorrow' });
  const side = h('span', { class: 'row-side' }, status, tomorrow);
  const link = h('a', { class: 'river-row', href: `/river/${encodeURIComponent(slug)}` },
    h('span', { class: 'row-main' }, name, meta), side);
  const star = favButton(slug, '', 'fav-row');
  const li = h('li', { class: 'river-item' }, link, star);
  let previous: SectionSummary | undefined;
  let previousDay: string | undefined;
  let statusKey: string | undefined;
  let tomorrowKey: string | undefined;
  let levelKey: string | undefined;
  let level: HTMLSpanElement | undefined;

  function update(s: SectionSummary, today: string): void {
    if (s === previous && today === previousDay) return;
    if (s.name !== previous?.name) {
      name.textContent = s.name;
      setFavouriteName(star, s.name);
    }
    if (s.status !== previous?.status) link.className = `river-row st-${s.status}`;
    if (s.name !== previous?.name || s.river !== previous?.river || s.region !== previous?.region || s.grade_text !== previous?.grade_text) {
      // The river's name only when the section's name doesn't already start with it. Region before
      // grade: a long grade is what gets cut short on a phone.
      meta.replaceChildren(...[
        s.river && !s.name.toLowerCase().startsWith(s.river.toLowerCase()) ? h('span', null, s.river) : null,
        h('span', { class: 'row-region' }, s.region),
        h('span', null, gradeLabel(s.grade_text)),
      ].filter((el) => el !== null));
    }
    const nextStatus = JSON.stringify([s.status, s.step, s.status_basis, s.status_confidence, s.stale, s.level == null, s.release_today, s.very_high_for_gauge]);
    if (nextStatus !== statusKey) {
      statusKey = nextStatus;
      status.replaceChildren(...[
        statusPill(s.status, 'sm', isEstimatedBasis(s.status_basis)),
        veryHighForGaugeTag(s),
        s.step ? h('span', { class: `step-tag s-${s.step}` }, STEP_LABEL[s.step]) : (estimateMark(s.status_basis, s.status_confidence) ?? unknownReason(s)),
        s.release_today ? h('span', { class: 'release-tag' }, s.slug === 'falls-of-lora-tidal-rapid' ? 'Ebb today' : 'Release today') : null,
      ].filter((el) => el !== null));
    }
    const nextTomorrow = JSON.stringify([s.outlook, s.status, s.status_tomorrow, s.status_tomorrow_range, s.tomorrow, s.step, s.step_tomorrow, s.tomorrow_date, today]);
    if (nextTomorrow !== tomorrowKey) {
      tomorrowKey = nextTomorrow;
      const tag = tomorrowTag(s);
      tomorrow.replaceChildren(...(tag ? [tag] : []));
    }
    const nextLevel = JSON.stringify([s.level, s.trend, s.stale, s.station_no, s.level_at, s.recent, s.min_level, s.max_level, s.tomorrow, s.tomorrow_date ?? today]);
    if (nextLevel !== levelKey) {
      levelKey = nextLevel;
      const el = s.level != null ? withSparkline(levelWithTrend(s.level, s.trend, s.stale), s) : h('span', { class: 'lvl lvl-none' }, s.station_no ? 'No reading' : 'No gauge');
      if (level) level.replaceWith(el);
      else side.append(el);
      level = el;
    }
    previous = s;
    previousDay = today;
  }

  return { li, star, update };
}


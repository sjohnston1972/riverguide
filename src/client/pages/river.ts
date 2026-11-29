// River section page.

import type { Gauge, SectionDetail, SectionGaugeLink } from '../../shared/types.ts';
import { ApiError, api, sectionOffline } from '../api.ts';
import { bandBar } from '../bandbar.ts';
import { communityPanel } from '../community.ts';
import { rainBetween } from '../rainlayer.ts';
import { errorBox, isEstimatedBasis, levelWithTrend, skeletonLines, statusPill, tomorrowTag, veryHighForGaugeTag } from '../components.ts';
import { gaugeBoard } from '../gaugeboard.ts';
import { append, clear, h, icon } from '../dom.ts';
import { favButton, setFavouriteName } from '../favourites.ts';
import { lastListHref } from '../filters.ts';
import { detailNow } from '../freshness.ts';
import type { LevelGraph } from '../graph.ts';
import { ICONS } from '../icons.ts';
import { goBackTo } from '../router.ts';
import {
  basisWording,
  clockDate,
  clockTime,
  formatLevel,
  RELATION_LABEL,
  relativeTime,
  STEP_LABEL,
  TREND_ARROW,
  TREND_LABEL,
  TYPICAL_LABEL,
  WTW_URL,
} from '../labels.ts';
import type { AppCtx, Page } from '../main.ts';
import { guideSection, nearbySection, type Place, placeItem } from './river/access.ts';
import { detailsStrip, sectionDetails } from './river/details.ts';
import { daysText, outlookLine } from './river/gauge.ts';
import { MIN_ZOOM, ONE_SCREEN, PANELS, PHONE } from './river/layout.ts';
import { calibrationLink, graphLink, wtwLink } from './river/links.ts';
import { releasesSection } from './river/releases.ts';
import { weatherBody } from './river/weather.ts';

/** The API's plain message when SEPA or Open-Meteo is down ("SEPA isn't responding just now..."). */
const upstreamMessage = (e: unknown): string | null => (e instanceof ApiError && e.code === 'upstream' ? e.message : null);

const PERIODS: [string, string][] = [
  ['P2D', '2 days'],
  ['P7D', '7 days'],
  ['P30D', '30 days'],
];
const PERIOD_DAYS: Record<string, number> = { P2D: 2, P7D: 7, P30D: 30 };
/** How often an open page fetches the section again, as the list does. */
const REFRESH_MS = 5 * 60_000;
/** Coming back to the page fetches again, unless the last fetch was this recent. */
const WAKE_MS = 60_000;
const CALM = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Clean-ups for one stretch of the page's life: one drawing of it, or one now card within that.
 * The page is drawn again when the layout changes, and the now card when the reading does, so what
 * each sets up (the graph, the map, observers, listeners) is tied to it rather than to the page.
 */
interface Scope {
  /** Ended: anything still loading for it stops there. */
  dead: boolean;
  signal: AbortSignal;
  add(cleanup: () => void): void;
  end(): void;
}

function scope(): Scope {
  const abort = new AbortController();
  const cleanups: (() => void)[] = [];
  const s: Scope = {
    dead: false,
    signal: abort.signal,
    add: (cleanup) => void cleanups.push(cleanup),
    end() {
      if (s.dead) return;
      s.dead = true;
      abort.abort();
      for (const c of cleanups.splice(0)) c();
    },
  };
  return s;
}

/** The now card and its graph card, with the choices to carry over when it is drawn again. */
interface NowCard {
  card: HTMLElement;
  graph: HTMLElement | null;
  keep(): { station: string | null; period: string };
  destroy(): void;
}

function noUpperLimit(d: SectionDetail, className: string): HTMLElement | null {
  return d.min_level != null && d.max_level == null
    ? h('p', { class: className }, 'No upper limit is known for this section.')
    : null;
}


/** "All rivers": when the list (or map) is the page behind this one, go Back to it as it was left, scroll included. It is the list last seen, which is where the link points. */
function backToList(e: MouseEvent): void {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (goBackTo((r) => r.name === 'list' || r.name === 'map')) e.preventDefault();
}

export function mountRiver(container: HTMLElement, slug: string, ctx: AppCtx): Page {
  const cleanups: (() => void)[] = [];
  let destroyed = false;
  /** The current drawing of the page. */
  let view = scope();

  const title = h('h1', { class: 'river-title' }, 'Loading river');
  const star = favButton(slug, '', 'fav-title');
  const head = h(
    'header',
    { class: 'river-head' },
    h('a', { class: 'back-link', href: lastListHref(), onclick: backToList }, icon(ICONS.back), 'All rivers'),
    h('div', { class: 'title-row' }, title, star),
  );
  // Shown when the page is the copy saved on this phone (public/sw.js).
  const offlineNote = h('p', { class: 'river-offline', role: 'status', hidden: true });
  const body = h('div', { class: 'river-body' }, skeletonLines(3, 'skel-block'));
  const article = h('article', { class: 'wrap river-page' }, head, body);
  container.append(article);
  ctx.setTitle('Loading');

  async function load(): Promise<void> {
    clear(body);
    body.append(skeletonLines(3, 'skel-block'));
    try {
      const d = await api.section(slug);
      if (destroyed) return;
      fetchedAt = Date.now();
      raw = d;
      showOffline(d);
      render(detailNow(d));
    } catch (e) {
      if (destroyed) return;
      clear(body);
      if (e instanceof ApiError && e.status === 404) {
        title.textContent = 'River section not found';
        ctx.setTitle('Not found');
        body.append(h('div', { class: 'notice' }, h('p', null, "There's no section at this address. It may have been renamed."), h('p', null, h('a', { href: '/' }, 'Browse all rivers'))));
      } else {
        title.textContent = 'River section';
        body.append(errorBox("Couldn't load this river section. Check your connection and try again.", () => void load()));
      }
    }
  }

  /** The section as last fetched, and when. */
  let raw: SectionDetail | null = null;
  let fetchedAt = 0;
  /** The section as shown: `raw` with any reading that has since gone stale marked so. */
  let shown: SectionDetail | null = null;
  /** Draws the parts of the current layout that show the reading again. */
  let redraw: ((fresh: SectionDetail) => void) | null = null;

  function showOffline(d: SectionDetail): void {
    offlineNote.hidden = !sectionOffline(slug);
    offlineNote.textContent = d.level_at ? `No connection. Levels from ${clockDate(d.level_at)}.` : 'No connection. Showing the last saved copy.';
  }

  /** Keeps "12 min ago" true while the page stays open. */
  function tickAges(): void {
    for (const el of article.querySelectorAll<HTMLElement>('[data-ago]')) el.textContent = `${el.dataset.agoLead ?? ''}${relativeTime(el.dataset.ago ?? null)}`;
  }

  /** A reading's age, kept current by tickAges. */
  const age = (g: Gauge, staleLead: string) =>
    h('span', { class: g.stale ? 'hero-time stale' : 'hero-time', 'data-ago': g.level_at, 'data-ago-lead': g.stale ? staleLead : null }, `${g.stale ? staleLead : ''}${relativeTime(g.level_at)}`);

  /** Show the section as it stands now: redrawn only when something a paddler sees has changed. */
  function apply(d: SectionDetail): void {
    raw = d;
    showOffline(d);
    const next = detailNow(d);
    if (!shown || !redraw) render(next);
    else if (next !== shown && JSON.stringify(next) !== JSON.stringify(shown)) redraw(next);
    else tickAges();
  }

  async function refresh(): Promise<void> {
    fetchedAt = Date.now();
    try {
      const d = await api.section(slug, true);
      if (!destroyed) apply(d);
    } catch {
      // Keep what is shown; it still ages.
      if (!destroyed && raw) apply(raw);
    }
  }

  function render(d: SectionDetail): void {
    view.end();
    const my = (view = scope());
    shown = d;
    ctx.setTitle(d.name);
    title.textContent = d.name;
    setFavouriteName(star, d.name);
    const region = [d.river !== d.name ? d.river : null, d.region].filter(Boolean).join(', ');
    // On phones the status band's details move up here, next to the name.
    const sub = PHONE.matches
      ? [region, ...sectionDetails(d).filter(([k]) => k !== 'Character').map(([k, v]) => (k === 'Grade' ? `Grade ${v}` : v))].join(' · ')
      : region;
    head.querySelector('.river-sub')?.remove();
    head.querySelector('.river-source')?.remove();
    head.append(
      h('p', { class: 'river-sub' }, sub),
      // Sections added from Where's the Water: their grade, length and access come from it.
      d.source === 'wtw' && !PHONE.matches ? h('p', { class: 'river-source muted' }, 'Section details from ', wtwLink(), '.') : '',
      offlineNote,
    );

    const reports = api.reports(slug);
    reports.catch(() => undefined);
    let now = nowCard(d);
    my.add(() => now.destroy());
    /** Phones: the pills, trend and gauge board, which show the reading too. */
    let phoneTop: ((fresh: SectionDetail) => void) | null = null;
    // New data (a refresh, or a report or vote that moved the band): a new now card in place of the
    // old one, whose graph and listeners go with it. The rest of the page stays as it is.
    redraw = (fresh) => {
      // A gauge linked or unlinked changes the layout itself.
      if (!fresh.links.length !== !shown?.links.length) return render(fresh);
      const active = document.activeElement;
      const focused = active && now.card.contains(active) ? active.id : '';
      shown = fresh;
      const next = nowCard(fresh, now.keep());
      now.card.replaceWith(next.card);
      if (now.graph && next.graph) now.graph.replaceWith(next.graph);
      now.destroy();
      now = next;
      phoneTop?.(fresh);
      if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
    };
    // A report or vote can recalibrate the band at once: refresh this page's status, and the river list next time it's shown.
    const onChange = () => {
      api.sections.invalidate();
      void refresh();
    };
    // The key is read when it is needed: on a direct link this can run before the site's config has loaded.
    const panel = communityPanel({ slug, gaugeName: d.gauge_name, siteKey: () => ctx.config()?.turnstile_site_key ?? null, data: reports, onChange });
    cleanups.push(() => panel.destroy());
    const community = panel.el;
    if (PHONE.matches) {
      phoneTop = renderPhone(d, now, community, my);
      return;
    }
    // Three groups: the river now (status card and level history); reports, releases and notes; weather,
    // access and nearby gauges. Phones stack them, tablets use two columns, wide desktops fit the page
    // on one screen with the last two groups as tiles (styles.css, .river-dash).
    const colNow = h('div', { class: 'col-now' }, now.card, now.graph);
    const releases = releasesSection(d);
    const guide = d.guide ? guideSection(d.guide) : null;
    const weather = weatherSection(d);
    const places = placesSection(d);
    const nearby = nearbySection(d);
    const colMid = h('div', { class: 'col-mid' }, releases, community, guide);
    const side = h('div', { class: 'col-side' }, weather, places, nearby);
    // One screen: the dam releases list sits under the level history (the left column has the room);
    // the other tiles fill two columns in this order, an odd last tile spanning both.
    const placeTiles = () => {
      const oneScreen = ONE_SCREEN.matches;
      if (releases) {
        if (oneScreen) colNow.append(releases);
        else colMid.prepend(releases);
      }
      const tiles = [weather, places, nearby, community, oneScreen ? null : releases, guide].filter((t): t is HTMLElement => t != null);
      for (const t of [weather, places, nearby, community, releases, guide]) t?.classList.remove('tile-wide');
      tiles.forEach((t, i) => (t.style.order = String(i)));
      if (tiles.length % 2) tiles[tiles.length - 1].classList.add('tile-wide');
    };
    placeTiles();
    ONE_SCREEN.addEventListener('change', placeTiles);
    my.add(() => ONE_SCREEN.removeEventListener('change', placeTiles));
    clear(body);
    body.append(h('div', { class: 'river-grid' }, colNow, h('div', { class: 'col-tiles' }, colMid, side)));
    // Content arrives in stages; fit again as it does (shrinking only, so nothing jumps back and forth).
    scheduleFit(true);
    void reports.then(() => scheduleFit(false), () => undefined);
  }

  // ---- Now card: section status and linked gauges (as tabs); the level history is its own card ----
  function nowCard(d: SectionDetail, kept?: { station: string | null; period: string }): NowCard {
    const my = scope();
    const askBtn = h(
      'button',
      { type: 'button', class: 'btn btn-primary btn-sm ask-btn', hidden: !ctx.config()?.chat_enabled, 'aria-label': 'Ask about this river' },
      icon(ICONS.chat),
      h('span', { class: 'ask-long' }, 'Ask about this river'),
      h('span', { class: 'ask-short', 'aria-hidden': 'true' }, 'Ask'),
    );
    askBtn.addEventListener('click', () => ctx.openChat({ slug: d.slug, name: d.name }));
    const onConfig = () => (askBtn.hidden = !ctx.config()?.chat_enabled);
    document.addEventListener('rg:config', onConfig);
    my.add(() => document.removeEventListener('rg:config', onConfig));

    // Headline gauge first, then the rest in ranked order.
    const headline = d.links.find((l) => l.station_no === d.station_no) ?? null;
    const links = headline ? [headline, ...d.links.filter((l) => l !== headline)] : d.links;

    const step = headline?.step ?? null;
    let basis: string | Node | null = null;
    if (d.status_basis === 'paddler') basis = h('span', null, 'Paddler levels from ', wtwLink(), '.', graphLink(headline?.calibration_url ?? null));
    else if (d.status_basis === 'manual') basis = 'Paddling band set manually.';
    else if (d.status_basis === 'community') basis = headline?.reason ?? 'Paddling band set from community reports.';
    else if (d.status_basis === 'estimate') basis = h('span', null, 'These levels are an estimate. ', calibrationLink(), '.');
    else if (d.status_basis === 'typical') basis = h('span', null, 'No paddling band for this section yet. ', calibrationLink(), '.');
    else if (d.status_basis === 'none') basis = 'No SEPA gauge is linked to this section.';

    const top = h(
      'div',
      { class: `status-hero st-${d.status}` },
      h(
        'div',
        { class: 'hero-top' },
        h('div', { class: 'hero-pills' }, statusPill(d.status, 'sm', isEstimatedBasis(d.status_basis)), veryHighForGaugeTag(d), step ? h('span', { class: `step-tag s-${step}` }, STEP_LABEL[step]) : null, tomorrowTag(d)),
        basis ? h('p', { class: 'hero-basis' }, basis) : null,
        noUpperLimit(d, 'hero-basis'),
        d.release_today ? h('p', { class: 'release-today' }, d.tide_ebbs || d.slug === 'falls-of-lora-tidal-rapid' ? 'Working ebb today.' : 'Scheduled release today.') : null,
      ),
      h('div', { class: 'hero-actions' }, askBtn),
      detailsStrip(d),
    );
    const card = h('section', { class: 'now-card', 'aria-label': 'Current status' }, top);
    if (!links.length) {
      card.append(h('div', { class: 'now-body' }, h('p', { class: 'muted' }, 'No SEPA gauge is linked to this section. Check the guidebook for level advice.')));
      return { card, graph: null, keep: () => ({ station: null, period: 'P2D' }), destroy: my.end };
    }

    const multi = links.length > 1;
    const panel = h('div', { class: 'gauge-panel', id: `gauge-panel-${d.slug}`, role: multi ? 'tabpanel' : null });
    const graphNote = h('p', { class: 'graph-note', hidden: true });
    const graphArea = h('div', { class: 'graph-area' });
    let selected = 0;
    let period = kept?.period ?? 'P2D';
    let graph: LevelGraph | null = null;
    let seq = 0;
    my.add(() => graph?.destroy());

    const tabs = links.map((l, i) => {
      const t = h(
        'button',
        { type: 'button', role: 'tab', class: 'gauge-tab', id: `gauge-tab-${l.station_no}`, 'aria-controls': panel.id, 'aria-selected': String(i === 0), tabindex: i === 0 ? '0' : '-1' },
        h('span', { class: 'gauge-tab-name' }, l.gauge.name),
        h('span', { class: 'gauge-tab-meta' }, statusPill(l.status, 'sm', isEstimatedBasis(l.basis)), l.gauge.level != null ? h('span', null, formatLevel(l.gauge.level)) : null),
      );
      t.addEventListener('click', () => select(i));
      t.addEventListener('keydown', (e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (selected + step + links.length) % links.length;
        select(next);
        tabs[next].focus();
      });
      return t;
    });

    const periodBtns = PERIODS.map(([p, label]) => {
      const b = h('button', { type: 'button', class: 'seg', 'aria-pressed': String(p === period) }, label);
      b.addEventListener('click', () => {
        period = p;
        periodBtns.forEach((x, i) => x.setAttribute('aria-pressed', String(PERIODS[i][0] === p)));
        void draw();
      });
      return b;
    });

    function select(i: number): void {
      selected = i;
      tabs.forEach((t, j) => {
        t.setAttribute('aria-selected', String(j === i));
        t.tabIndex = j === i ? 0 : -1;
      });
      if (multi) panel.setAttribute('aria-labelledby', tabs[i].id);
      renderPanel();
      void draw();
    }

    function renderPanel(): void {
      panel.replaceChildren(...gaugeDetail(links[selected], d.status_basis === 'paddler' ? d.station_no : null));
    }

    async function draw(): Promise<void> {
      const mine = ++seq;
      const link = links[selected];
      graph?.destroy();
      graph = null;
      graphNote.hidden = true;
      graphNote.textContent = '';
      graphArea.replaceChildren(h('div', { class: 'skel skel-graph', 'aria-hidden': 'true' }));
      try {
        // Rain is extra: the graph still draws without it.
        const [hist, rain, mod] = await Promise.all([
          api.history(link.station_no, period, my.signal),
          api.rain(link.station_no, period, my.signal).catch(() => null),
          import('../graph.ts'),
        ]);
        if (my.dead || mine !== seq) return;
        graphArea.replaceChildren();
        graphArea.removeAttribute('role');
        graphArea.removeAttribute('aria-label');
        const g = link.gauge;
        if (!hist.points.length) {
          graphArea.append(
            h(
              'p',
              { class: 'muted graph-empty' },
              hist.unavailable
                ? `SEPA isn't providing readings at the moment${g.level != null ? `. Last reading ${formatLevel(g.level)}, ${relativeTime(g.level_at)}` : ''}.`
                : 'No readings for this period.',
            ),
          );
          return;
        }
        // SEPA down: kept outside graphArea's role="img" so screen readers can read it.
        if (hist.unavailable) {
          const lastAt = hist.points[hist.points.length - 1].t;
          graphNote.textContent = `SEPA isn't providing readings at the moment: showing readings up to ${clockTime(lastAt)}.`;
          graphNote.hidden = false;
        }
        const outlook = link.gauge.stale ? null : link.gauge.outlook;
        graph = mod.levelGraph(graphArea, hist.points, {
          min: link.min_level,
          max: link.max_level,
          fill: ONE_SCREEN.matches || PHONE.matches,
          rain,
          outlook,
          days: PERIOD_DAYS[period] ?? 2,
        });
        scheduleFit(false);
        const vs = hist.points.map((p) => p.v);
        const fell = rain ? rainBetween(rain, Date.parse(hist.points[0].t), Date.now()) : null;
        graphArea.setAttribute('role', 'img');
        graphArea.setAttribute(
          'aria-label',
          `Level at ${link.gauge.name}, last ${PERIODS.find(([p]) => p === period)?.[1] ?? period}: now ${formatLevel(vs[vs.length - 1])}, ` +
            `lowest ${formatLevel(Math.min(...vs))}, highest ${formatLevel(Math.max(...vs))}.` +
            (fell != null ? ` ${Math.round(fell)} mm of rain at the gauge.` : '') +
            (outlook?.tomorrow ? ` Tomorrow about ${formatLevel(outlook.tomorrow.level)}.` : ''),
        );
      } catch (e) {
        if (my.dead || mine !== seq || (e instanceof DOMException && e.name === 'AbortError')) return;
        graphArea.replaceChildren(errorBox(upstreamMessage(e) ?? "Couldn't load the level history.", () => void draw()));
      }
    }

    card.append(h('div', { class: 'now-body' }, multi ? h('div', { class: 'gauge-tabs', role: 'tablist', 'aria-label': 'Linked SEPA gauges' }, tabs) : null, panel));
    // Follows the selected gauge tab.
    const graphCard = h(
      'section',
      { class: 'now-graph' },
      h('div', { class: 'now-graph-head' }, h('h2', null, 'Level history'), h('div', { class: 'segmented', role: 'group', 'aria-label': 'Period' }, periodBtns)),
      graphNote,
      graphArea,
    );
    // Entering or leaving the one-screen layout changes how the graph is sized.
    const onLayout = () => graph?.setFill(ONE_SCREEN.matches || PHONE.matches);
    ONE_SCREEN.addEventListener('change', onLayout);
    my.add(() => ONE_SCREEN.removeEventListener('change', onLayout));
    // Drawn again for new data: stay on the gauge and period that were chosen.
    select(Math.max(0, links.findIndex((l) => l.station_no === kept?.station)));
    return { card, graph: graphCard, keep: () => ({ station: links[selected].station_no, period }), destroy: my.end };
  }

  // ---- Phones: one screen, the gauge board first, everything else on panels you swipe to ----
  function renderPhone(d: SectionDetail, now: NowCard, community: HTMLElement, my: Scope): (fresh: SectionDetail) => void {
    // The pills and the Scale panel show the reading: they are drawn again, with the now card, when it changes.
    let top = scope();
    my.add(() => top.end());
    const topPills = (d: SectionDetail) => [statusPill(d.status, 'sm', isEstimatedBasis(d.status_basis)), veryHighForGaugeTag(d), d.step ? h('span', { class: `step-tag s-${d.step}` }, STEP_LABEL[d.step]) : null, tomorrowTag(d)];
    const scaleBody = (d: SectionDetail): Array<Node | null> => {
      const headline = d.links.find((l) => l.station_no === d.station_no) ?? null;
      const g = headline?.gauge ?? null;
      // One line: trend, gauge, age. The level itself is the board's Now pill.
      const lead = g
        ? g.level != null && !g.stale && g.trend !== 'unknown'
          ? h('b', { class: `trend-${g.trend}` }, `${TREND_ARROW[g.trend]} ${TREND_LABEL[g.trend]}`)
          : g.level == null
            ? 'No reading'
            : null
        : null;
      const reading = g
        ? h('p', { class: 'phone-trend' }, lead, `${lead ? ' at ' : ''}${g.name} · `, age(g, 'stale: last reading '))
        : null;
      const board = headline ? gaugeBoard(headline, (cleanup) => top.add(cleanup)) : null;
      return board
        ? [reading, board, noUpperLimit(d, 'muted')]
        : [reading, h('p', { class: 'muted' }, d.links.length ? 'No paddling band or typical range for this gauge yet.' : 'No SEPA gauge is linked to this section. Check the guidebook for level advice.')];
    };

    // Credits close the last panel (the site footer is hidden on this layout); the full licence
    // details are on the About page it links to.
    const credits = h(
      'div',
      { class: 'panel-credits' },
      h(
        'p',
        null,
        'River levels: contains SEPA data © Scottish Environment Protection Agency and database right. Dam releases: SSE freshet schedule via SEPA. Paddler levels and extra sections from ',
        h('a', { href: WTW_URL, target: '_blank', rel: 'noopener' }, "Where's the Water"),
        ', maintained by Jonathan Riddell. Weather: Open-Meteo. Maps © OpenStreetMap contributors.',
      ),
      h('p', null, h('a', { href: '/about' }, 'About River Guide, data sources and licences')),
    );

    const content: Record<(typeof PANELS)[number][0], Array<Node | null>> = {
      scale: scaleBody(d),
      // The graph leads, filling the screen; the reading and outlook follow.
      level: [now.graph, now.card, releasesSection(d)],
      weather: [weatherSection(d) ?? h('p', { class: 'muted' }, 'No location for a forecast.')],
      access: [
        placesSection(d),
        nearbySection(d),
        d.guide ? guideSection(d.guide) : null,
        d.source === 'wtw' ? h('p', { class: 'river-source muted' }, 'Section details from ', wtwLink(), '.') : null,
      ],
      reports: [community, credits],
    };
    // Only the panel on screen can be reached: the others are inert, so Tab can't land on something
    // off-screen (which would also drag the row of panels sideways).
    const panels = PANELS.map(([key, label], i) =>
      h('section', { class: `panel panel-${key}`, id: `panel-${key}`, role: 'tabpanel', 'aria-label': label, 'aria-labelledby': `tab-${key}`, tabindex: i === 0 ? '0' : '-1', inert: i !== 0 }, content[key]),
    );
    const swipe = h('div', { class: 'swipe' }, panels);
    // One tab stop for the row of tabs; the arrow keys move along it.
    const tabs = PANELS.map(([key, label, svgIcon], i) =>
      h(
        'button',
        { type: 'button', role: 'tab', class: 'panel-tab', id: `tab-${key}`, 'aria-controls': `panel-${key}`, 'aria-selected': String(i === 0), tabindex: i === 0 ? '0' : '-1' },
        icon(svgIcon),
        h('span', null, label),
      ),
    );
    const mark = (i: number) => {
      tabs.forEach((b, j) => {
        b.setAttribute('aria-selected', String(j === i));
        b.tabIndex = j === i ? 0 : -1;
      });
      panels.forEach((p, j) => {
        p.tabIndex = j === i ? 0 : -1;
        p.toggleAttribute('inert', j !== i);
      });
    };
    /** The panel a tab press is scrolling to. The ones passed on the way aren't marked: that would take the focus off the tab. */
    let heading: number | null = null;
    const aim = (i: number) => {
      heading = i;
      mark(i);
    };
    // Where each panel really starts (there is a gap between them), and no glide for readers who ask for less motion.
    const go = (i: number) => {
      aim(i);
      swipe.scrollTo({ left: panels[i].offsetLeft - panels[0].offsetLeft, behavior: CALM.matches ? 'auto' : 'smooth' });
    };
    const nearest = () => {
      const at = swipe.scrollLeft + panels[0].offsetLeft;
      return panels.reduce((best, p, j) => (Math.abs(p.offsetLeft - at) < Math.abs(panels[best].offsetLeft - at) ? j : best), 0);
    };
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => go(i));
      b.addEventListener('keydown', (e) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (i + step + tabs.length) % tabs.length;
        go(next);
        tabs[next].focus();
      });
    });
    let frame = 0;
    swipe.addEventListener('scroll', () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const i = nearest();
        if (heading != null && i !== heading) return;
        heading = null;
        mark(i);
      });
    }, { passive: true });
    // A finger, wheel or key on the panels takes over from a tab press, and so does the scroll coming to rest.
    for (const type of ['touchstart', 'pointerdown', 'wheel', 'keydown']) swipe.addEventListener(type, () => (heading = null), { passive: true });
    swipe.addEventListener('scrollend', () => {
      heading = null;
      mark(nearest());
    });
    my.add(() => cancelAnimationFrame(frame));
    // "Please help provide calibration data" scrolls to the report form and focuses it: it has to be reachable first.
    community.addEventListener('rg:open-report', () => aim(PANELS.findIndex(([key]) => key === 'reports')));

    const pills = h('div', { class: 'hero-pills phone-pills' }, topPills(d));
    clear(body);
    // The tabs come before the panels for keyboards and screen readers; the stylesheet keeps them at the bottom.
    body.append(pills, h('nav', { class: 'panel-tabs', role: 'tablist', 'aria-label': 'River details' }, tabs), swipe);
    return (fresh) => {
      top.end();
      top = scope();
      clear(pills);
      append(pills, topPills(fresh));
      const scale = panels[PANELS.findIndex(([key]) => key === 'scale')];
      clear(scale);
      append(scale, scaleBody(fresh));
    };
  }

  /** One linked gauge: reading, band bar and compact facts. */
  /** `citedGauge`: the gauge whose Where's the Water levels the status header already cites. */
  function gaugeDetail(l: SectionGaugeLink, citedGauge: string | null = null): Node[] {
    const g = l.gauge;
    let band = 'None set for this gauge';
    if (l.levels && l.basis === 'paddler')
      band = `Runnable ${formatLevel(l.levels.scrape)} to ${formatLevel(l.levels.very_high)} (scrape to high)`;
    else if (l.min_level != null && l.max_level != null) band = `Runnable ${formatLevel(l.min_level)} to ${formatLevel(l.max_level)}`;
    else if (l.min_level != null) band = `Runnable from ${formatLevel(l.min_level)}`;
    else if (l.max_level != null) band = `Too high above ${formatLevel(l.max_level)}`;
    const typical =
      g.typical_low != null && g.typical_high != null
        ? `${TYPICAL_LABEL[g.typical_status]} (${formatLevel(g.typical_low)} to ${formatLevel(g.typical_high)})`
        : TYPICAL_LABEL[g.typical_status];
    const rows: [string, string][] = [['Gauge', `${g.name}, ${RELATION_LABEL[l.relation]}`], ['Paddling band', band]];
    const estimate = l.basis === 'guide' || l.basis === 'duration' || l.basis === 'typical-relative';
    if ((l.min_level != null || l.max_level != null) && l.basis !== 'paddler') rows.push(['Basis', estimate ? 'Estimate' : basisWording(l.basis, l.confidence)]);
    if (g.days_reached_pct != null) rows.push(['How often', `This level is reached on ${daysText(g.days_reached_pct)} of days`]);
    rows.push(['Typical range', typical]);

    const out: Node[] = [
      h(
        'p',
        { class: 'hero-reading' },
        g.level != null ? levelWithTrend(g.level, g.trend) : h('span', { class: 'lvl lvl-none' }, 'No reading'),
        h('span', { class: 'hero-gauge' }, g.trend !== 'unknown' && g.level != null ? `${TREND_LABEL[g.trend]} at ${g.name}` : `at ${g.name}`),
        age(g, 'Stale: last reading '),
      ),
    ];
    const ol = outlookLine(l);
    if (ol) out.push(ol);
    const bar = bandBar(l);
    if (bar) {
      // On phones the headline gauge's scale is the gauge board on the first panel.
      if (l.station_no === shown?.station_no) bar.classList.add('is-headline');
      out.push(bar);
    }
    out.push(h('dl', { class: 'gauge-facts' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])));
    if (l.basis === 'paddler') {
      // The header already cites the headline gauge's levels; only other gauges need their own line.
      if (l.levels && l.station_no === citedGauge) return out;
      out.push(
        h(
          'p',
          { class: 'reason' },
          l.levels ? 'Paddler levels from ' : 'Gauge chosen by ',
          wtwLink(),
          l.levels ? '.' : '; no paddler levels set for it yet.',
          graphLink(l.calibration_url),
        ),
      );
    } else if (!estimate && l.reason) out.push(h('p', { class: 'reason' }, l.reason));
    return out;
  }

  // ---- Weather ----
  function weatherSection(d: SectionDetail): HTMLElement | null {
    const at = d.lat != null && d.lon != null ? { lat: d.lat, lon: d.lon } : d.put_in;
    if (!at) return null;
    const my = view;
    const box = h('div', null, skeletonLines(2, 'skel-row'));
    const run = async () => {
      box.replaceChildren(skeletonLines(2, 'skel-row'));
      try {
        const w = await api.weather(at.lat, at.lon, my.signal);
        // The page has gone, or been drawn again: nothing to fit, and no observers to leave behind.
        if (my.dead) return;
        box.replaceChildren(...weatherBody(w));
        scheduleFit(false);
        fitWeatherPanel(box, my);
      } catch (e) {
        if (my.dead || (e instanceof DOMException && e.name === 'AbortError')) return;
        box.replaceChildren(errorBox(upstreamMessage(e) ?? "Couldn't load the forecast.", () => void run()));
      }
    };
    void run();
    return h('section', { class: 'block weather' }, h('h2', null, 'Rain and weather'), box);
  }

  /**
   * Phones: the Weather tab should never need scrolling. If it doesn't fit the screen (a short phone,
   * large text), step it down: wx-compact, wx-tight, then wx-min (styles.css).
   */
  function fitWeatherPanel(inside: HTMLElement, my: Scope): void {
    const panel = inside.closest<HTMLElement>('.panel-weather');
    if (!panel) return;
    const steps = ['wx-compact', 'wx-tight', 'wx-min'];
    // Steps down only, once things settle (fonts, icons, the forecast): measuring the full size again
    // straight after compacting isn't reliable, and would flip back and forth.
    const stepDown = () => {
      if (!PHONE.matches) return;
      for (const step of steps) {
        if (panel.scrollHeight <= panel.clientHeight + 1) break;
        panel.classList.add(step);
      }
    };
    // Starting again from full size is only done at settled moments: once the fonts have loaded,
    // each time the tab is swiped to (the text size may have changed), and for a new screen size.
    const restart = () => {
      panel.classList.remove(...steps);
      stepDown();
    };
    let timer = 0;
    const later = (fn: () => void) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fn, 250);
    };
    later(restart);
    void document.fonts?.ready.then(() => later(restart));
    const content = new ResizeObserver(() => later(stepDown));
    content.observe(inside);
    let size = `${panel.clientWidth}x${panel.clientHeight}`;
    const screen = new ResizeObserver(() => {
      const now = `${panel.clientWidth}x${panel.clientHeight}`;
      if (now === size) return;
      size = now;
      later(restart);
    });
    screen.observe(panel);
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && later(restart), { threshold: 0.5 });
    io.observe(panel);
    my.add(() => (window.clearTimeout(timer), content.disconnect(), screen.disconnect(), io.disconnect()));
  }

  // ---- Put-in / take-out ----
  function placesSection(d: SectionDetail): HTMLElement | null {
    const put = d.put_in as Place | null;
    const take = d.take_out as Place | null;
    const centre = d.lat != null && d.lon != null ? { lat: d.lat, lon: d.lon } : null;
    if (!put && !take && !centre) return null;
    const my = view;

    const mapEl = h('div', { class: 'mini-map', role: 'region', 'aria-label': 'Map of put-in and take-out' });
    const approx = d.location_precision === 'approx' || put?.precision === 'approx' || take?.precision === 'approx';
    const list = h(
      'ul',
      { class: 'places' },
      put ? placeItem('Put-in', put) : null,
      take ? placeItem('Take-out', take) : null,
      !put && !take && centre ? h('li', null, h('span', { class: 'place-tag' }, 'Section'), h('span', null, 'Section location only. Check the guidebook for access points.')) : null,
    );

    // Leaflet (~50 kB) and the tiles load only when the map is about to scroll into view: on a phone it sits
    // below the level graph the reader came for.
    const loadMap = () =>
      import('../maplib.ts')
        .then(({ L, baseMap, cssColor }) => {
          if (my.dead) return;
          const map = baseMap(mapEl, { scrollWheelZoom: false });
          my.add(() => map.remove());
          const pts: [number, number][] = [];
          const add = (p: { lat: number; lon: number }, label: string, letter: string, kind: 'put' | 'take') => {
            const m = L.marker([p.lat, p.lon], {
              icon: L.divIcon({ className: `place-marker place-marker-${kind}`, html: `<span>${letter}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
              title: label,
              alt: label,
            });
            m.bindPopup(h('div', null, h('strong', null, label)));
            m.addTo(map);
            pts.push([p.lat, p.lon]);
          };
          if (put) add(put, `Put-in: ${put.label}`, 'P', 'put');
          if (take) add(take, `Take-out: ${take.label}`, 'T', 'take');
          if (!pts.length && centre) {
            const circle = L.circleMarker([centre.lat, centre.lon], { radius: 9, color: cssColor('--loch', '#1c6596'), weight: 2, dashArray: approx ? '3 3' : undefined, fillOpacity: 0.25 }).addTo(map);
            const onTheme = () => circle.setStyle({ color: cssColor('--loch', '#1c6596') });
            document.addEventListener('rg:theme', onTheme);
            cleanups.push(() => document.removeEventListener('rg:theme', onTheme));
            pts.push([centre.lat, centre.lon]);
          }
          if (pts.length === 1) map.setView(pts[0], 12);
          else map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 14 });
        })
        .catch(() => mapEl.replaceChildren(h('p', { class: 'muted' }, "Couldn't load the map.")));
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          io.disconnect();
          void loadMap();
        },
        { rootMargin: '300px' },
      );
      io.observe(mapEl);
      my.add(() => io.disconnect());
    } else void loadMap();

    return h(
      'section',
      { class: 'block places-block' },
      h('h2', null, 'Put-in and take-out'),
      mapEl,
      list,
      h('p', { class: 'muted precision' }, approx ? 'Approximate location: positions are estimated from place names.' : 'Exact positions.'),
    );
  }

  // Wide desktops: the whole page on one screen (styles.css). Only while this page is mounted.
  document.documentElement.classList.add('river-dash', 'river-phone');
  // Crossing the phone breakpoint (rotating, resizing) swaps between the swipe and column layouts.
  const onPhoneChange = () => {
    if (shown && !destroyed) render(shown);
  };
  // An open page keeps up: every few minutes while it is on screen, and as soon as it is looked at
  // again (timers don't run in a hidden tab or a closed app). Each minute the ages are brought up to date.
  const keepUp = (maxAge: number) => {
    if (destroyed || !raw || document.visibilityState !== 'visible') return;
    if (Date.now() - fetchedAt >= maxAge) void refresh();
    else apply(raw);
  };
  const minute = window.setInterval(() => keepUp(REFRESH_MS), 60_000);
  const onWake = () => keepUp(WAKE_MS);
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('pageshow', onWake);
  cleanups.push(() => {
    window.clearInterval(minute);
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('pageshow', onWake);
  });
  PHONE.addEventListener('change', onPhoneChange);
  cleanups.push(() => PHONE.removeEventListener('change', onPhoneChange));
  // If the layout still doesn't fit the window (a short laptop screen), scale the page down until it
  // does rather than hiding anything. The two list tiles (reports, dam releases) scroll in place instead.
  let zoom = 1;
  const overflowing = () => {
    const de = document.documentElement;
    if (de.scrollHeight > de.clientHeight + 1) return true;
    const boxes = [...article.querySelectorAll<HTMLElement>('.col-now, .col-mid > :not(.community, .releases), .col-side > *')];
    return boxes.some((b) => b.scrollHeight > b.clientHeight + 1);
  };
  const fit = (fromFull: boolean) => {
    if (destroyed) return;
    if (!ONE_SCREEN.matches) {
      article.style.zoom = '';
      zoom = 1;
      return;
    }
    const apply = (z: number) => {
      article.style.zoom = z === 1 ? '' : String(z);
    };
    // The current zoom still fits (new data, same window): nothing to do. Otherwise the largest zoom
    // that fits, to the nearest 0.01, found by halving: at most six layouts instead of eleven.
    if (!fromFull) {
      apply(zoom);
      if (!overflowing()) return;
    }
    apply(1);
    if (!overflowing()) {
      zoom = 1;
      return;
    }
    let lo = MIN_ZOOM; // assumed to fit (or the smallest allowed)
    let hi = 1; // known not to fit
    while (hi - lo > 0.01) {
      const mid = Math.round(((lo + hi) / 2) * 100) / 100;
      if (mid <= lo || mid >= hi) break;
      apply(mid);
      if (overflowing()) hi = mid;
      else lo = mid;
    }
    zoom = lo;
    apply(zoom);
  };
  let fitTimer = 0;
  const scheduleFit = (fromFull: boolean) => {
    window.clearTimeout(fitTimer);
    fitTimer = window.setTimeout(() => fit(fromFull), 120);
  };
  const onResize = () => scheduleFit(true);
  window.addEventListener('resize', onResize);
  ONE_SCREEN.addEventListener('change', onResize);
  cleanups.push(() => {
    window.clearTimeout(fitTimer);
    window.removeEventListener('resize', onResize);
    ONE_SCREEN.removeEventListener('change', onResize);
  });
  void load();
  return {
    destroy() {
      destroyed = true;
      view.end();
      document.documentElement.classList.remove('river-dash', 'river-phone');
      for (const c of cleanups) c();
    },
  };
}

// Sections map (lazy-loaded with Leaflet).

import type { SectionStatus, SectionSummary } from '../shared/types.ts';
import { estimateMark, isEstimatedBasis, levelWithTrend, statusPill, tomorrowTag, unknownReason, veryHighForGaugeTag } from './components.ts';
import { h } from './dom.ts';
import { gradeLabel, STATUS_LABEL, STEP_LABEL } from './labels.ts';
import { baseMap, L, SCOTLAND_BOUNDS } from './maplib.ts';

export interface SectionsMap {
  setSections(list: SectionSummary[], quiet?: boolean): void;
  show(): void;
  destroy(): void;
}

const LEGEND: SectionStatus[] = ['runnable', 'low', 'high', 'unknown'];

function popup(s: SectionSummary): HTMLElement {
  return h(
    'div',
    { class: 'map-popup' },
    h('a', { class: 'popup-name', href: `/river/${encodeURIComponent(s.slug)}` }, s.name),
    h('p', { class: 'popup-meta' }, `${gradeLabel(s.grade_text)}, ${s.region}`),
    h(
      'p',
      { class: 'popup-status' },
      statusPill(s.status, 'sm', isEstimatedBasis(s.status_basis)),
      veryHighForGaugeTag(s),
      s.step ? h('span', { class: `step-tag s-${s.step}` }, STEP_LABEL[s.step]) : (estimateMark(s.status_basis, s.status_confidence) ?? unknownReason(s)),
      s.level != null ? levelWithTrend(s.level, s.trend, s.stale) : null,
      tomorrowTag(s),
    ),
    s.location_precision === 'approx' ? h('p', { class: 'popup-approx' }, 'Approximate location') : null,
    h('a', { class: 'popup-link', href: `/river/${encodeURIComponent(s.slug)}` }, 'Open river page'),
  );
}

export function createSectionsMap(el: HTMLElement): SectionsMap {
  // Markers are small DOM elements (divIcons), not a canvas: each one moves with
  // the map while dragging, so nothing is redrawn (or jumps) when the drag ends.
  const map = baseMap(el);
  map.fitBounds(SCOTLAND_BOUNDS);
  const layer = L.layerGroup().addTo(map);
  let lastKey = '';
  let fitTimer: number | undefined;
  const markers = new Map<string, { marker: L.Marker; section: SectionSummary }>();

  const legend = new L.Control({ position: 'bottomleft' });
  legend.onAdd = () => {
    const box = h(
      'div',
      { class: 'map-legend' },
      LEGEND.map((s) => h('div', { class: 'legend-item' }, h('span', { class: `legend-dot dot-${s}`, 'aria-hidden': 'true' }), STATUS_LABEL[s])),
      h('div', { class: 'legend-item' }, h('span', { class: 'legend-dot dot-estimate', 'aria-hidden': 'true' }), 'Outlined: estimate (solid: set)'),
      h('div', { class: 'legend-item' }, h('span', { class: 'legend-dot dot-approx', 'aria-hidden': 'true' }), 'Approximate location'),
    );
    L.DomEvent.disableClickPropagation(box);
    return box;
  };
  legend.addTo(map);

  function draw(current: SectionSummary[], quiet: boolean): void {
    if (!quiet) layer.clearLayers();
    const visible = new Set(current.filter((s) => s.lat != null && s.lon != null).map((s) => s.slug));
    for (const [slug, { marker }] of markers) {
      if (!visible.has(slug)) {
        layer.removeLayer(marker);
        markers.delete(slug);
      }
    }
    const pts: L.LatLngTuple[] = [];
    // Runnable on top.
    const ordered = [...current].sort((a, b) => (a.status === 'runnable' ? 1 : 0) - (b.status === 'runnable' ? 1 : 0));
    for (const s of ordered) {
      if (s.lat == null || s.lon == null) continue;
      pts.push([s.lat, s.lon]);
      const cached = markers.get(s.slug);
      const approx = s.location_precision === 'approx';
      const estimated = isEstimatedBasis(s.status_basis) && s.status !== 'unknown';
      const size = approx ? 16 : 18;
      const icon = () =>
        L.divIcon({
          className: `river-pin pin-${s.status}${estimated ? ' pin-estimate' : ''}${approx ? ' pin-approx' : ''}`,
          html: '',
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2],
        });
      const label = `${s.name}: ${STATUS_LABEL[s.status]}${estimated ? ' (estimated band)' : ''}`;
      if (cached) {
        const { marker, section: prev } = cached;
        cached.section = s;
        const open = marker.isPopupOpen() ? marker.getPopup() : undefined;
        const autoPan = open?.options.autoPan;
        // Moving or updating an open popup normally pans the map to make it fit.
        if (open) open.options.autoPan = false;
        if (s.lat !== prev.lat || s.lon !== prev.lon) marker.setLatLng([s.lat, s.lon]);
        const prevEstimated = isEstimatedBasis(prev.status_basis) && prev.status !== 'unknown';
        if (s.status !== prev.status || approx !== (prev.location_precision === 'approx') || estimated !== prevEstimated) {
          marker.setIcon(icon());
          marker.setZIndexOffset(s.status === 'runnable' ? 1000 : 0);
        }
        if (s.name !== prev.name || s.status !== prev.status || estimated !== prevEstimated) {
          marker.options.title = marker.options.alt = label;
          marker.getElement()?.setAttribute('title', label);
          marker.setTooltipContent(h('span', null, label));
        }
        if (!layer.hasLayer(marker)) marker.addTo(layer);
        if (open) {
          const content = open.getElement()?.querySelector('.map-popup');
          const updated = popup(s);
          if (content && !content.isEqualNode(updated)) {
            const focus = document.activeElement;
            const selector = focus === content.firstElementChild ? '.popup-name' : focus === content.lastElementChild ? '.popup-link' : null;
            open.update();
            if (selector) open.getElement()?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
          }
          open.options.autoPan = autoPan;
        }
        continue;
      }
      const m = L.marker([s.lat, s.lon], {
        icon: icon(),
        title: label,
        alt: label,
        zIndexOffset: s.status === 'runnable' ? 1000 : 0,
        riseOnHover: true,
        // Let presses on a marker reach the map, so a drag can start anywhere
        // (Leaflet markers swallow them by default); a tap still opens the popup.
        bubblingMouseEvents: true,
      });
      const entry = { marker: m, section: s };
      m.bindPopup(() => popup(entry.section), { maxWidth: 260 });
      // DOM content, never an HTML string: Leaflet sets string tooltips via innerHTML.
      m.bindTooltip(h('span', null, label), { direction: 'top', offset: [0, -10] });
      m.addTo(layer);
      markers.set(s.slug, entry);
    }
    // Refit once the results settle, not on every keystroke while searching.
    const key = current.map((s) => s.slug).join(',');
    if (key !== lastKey) {
      const first = lastKey === '';
      lastKey = key;
      if (quiet) return;
      window.clearTimeout(fitTimer);
      fitTimer = window.setTimeout(() => {
        if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [24, 24], maxZoom: 11, animate: false });
      }, first ? 0 : 400);
    }
  }

  return {
    setSections(list, quiet = false) {
      draw(list, quiet);
    },
    show() {
      map.invalidateSize();
    },
    destroy() {
      window.clearTimeout(fitTimer);
      map.remove();
    },
  };
}

// River page access: put-in / take-out items, nearby gauges, guidebook notes.

import { distanceKm } from '../../../shared/geo.ts';
import type { Gauge, GuideText, PlacePoint, SectionDetail } from '../../../shared/types.ts';
import { levelWithTrend } from '../../components.ts';
import { h } from '../../dom.ts';
import { TYPICAL_LABEL } from '../../labels.ts';

export type Place = PlacePoint & { precision?: string };

export function placeItem(tag: string, p: Place): HTMLElement {
  const dir = `https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  return h(
    'li',
    null,
    h('span', { class: 'place-tag' }, tag),
    h('span', { class: 'place-label' }, p.label || `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`),
    h('a', { class: 'place-dir', href: dir, target: '_blank', rel: 'noopener', 'aria-label': `Directions to ${tag.toLowerCase()}` }, 'Directions'),
  );
}

// ---- Nearby ----
export function nearbySection(d: SectionDetail): HTMLElement | null {
  if (!d.nearby_gauges.length) return null;
  const from = d.lat != null && d.lon != null ? { lat: d.lat, lon: d.lon } : null;
  return h(
    'section',
    { class: 'block nearby-block' },
    h('h2', null, 'Other gauges nearby'),
    h('ul', { class: 'nearby' }, d.nearby_gauges.map((g) => nearbyItem(g, from))),
  );
}

function nearbyItem(g: Gauge, from: { lat: number; lon: number } | null): HTMLElement {
  const km = from ? distanceKm(from, g) : null;
  return h(
    'li',
    { class: 'nearby-item' },
    h('div', { class: 'nearby-main' }, h('span', { class: 'nearby-name' }, g.name), h('span', { class: 'muted' }, [g.river, km != null ? `${km.toFixed(km < 10 ? 1 : 0)} km away` : null].filter(Boolean).join(', '))),
    h(
      'div',
      { class: 'nearby-side' },
      g.level != null ? levelWithTrend(g.level, g.trend) : h('span', { class: 'lvl lvl-none' }, 'No reading'),
      h('span', { class: g.stale ? 'reading-time stale' : 'reading-time' }, g.stale ? 'Stale' : TYPICAL_LABEL[g.typical_status].replace(' its', '')),
    ),
  );
}

// ---- Guide text ----
export function guideSection(gt: GuideText): HTMLElement | null {
  const fields: [string, string][] = [
    ['Description', gt.description],
    ['Hazards', gt.hazards],
    ['Access', gt.access],
    ['Water level', gt.water_level],
    ['Other notes', gt.other],
  ];
  const present = fields.filter(([, v]) => v && v.trim());
  if (!present.length) return null;
  return h(
    'section',
    { class: 'block guide' },
    h('h2', null, 'Guidebook notes'),
    h('p', { class: 'muted' }, 'Summarised from guidebook information. Always check a current guidebook.'),
    present.map(([k, v]) => h('div', { class: 'guide-field' }, h('h3', null, k), h('p', null, v.trim()))),
  );
}

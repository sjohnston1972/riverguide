// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ForecastAccuracy, GaugeAccuracy } from '../src/shared/types.ts';

const stats = (miss: number, bias: number) => ({ n: 30, miss, bias, high: 0.5, close: 0.4, low: 0.1, inside: 0.78, beat_same: 0.51 });
const gauge = (station_no: string, name: string, miss: number, bias: number) => ({
  station_no, name, river: 'Nith', t1: { ten: { n: 30, miss, bias }, peak: { n: 30, miss: miss / 2, bias: -bias } }, t2: { ten: null, peak: null },
});
const data: ForecastAccuracy = {
  at: '2026-12-19T07:22:00Z', days: 30,
  totals: { t1: { ten: stats(0.07, 0.05), peak: stats(0.06, 0) }, t2: { ten: stats(0.08, 0.05), peak: null } },
  daily: ['2026-12-16', '2026-12-17'].map((day) => ({ day, miss: { t1: { ten: 0.07, peak: 0.06 }, t2: { ten: 0.08, peak: null } }, same: { t1: { ten: 0.09, peak: 0.1 }, t2: { ten: 0.1, peak: null } } })),
  method_changes: ['2026-12-17'],
  gauges: [gauge('1', 'Small', 0.03, 0.01), gauge('2', 'Big', 0.4, 0.3)],
};
const one: GaugeAccuracy = { station_no: '2', name: 'Big', river: 'Nith', days: [{ day: '2026-12-17', t1: { level: 1.2, lo: 1, hi: 1.4 }, t2: null, ten: 1.05, peak: 1.3 }] };
const gaugeAccuracy = vi.fn(async (_no: string) => one);
vi.mock('../src/client/api.ts', () => ({ api: { forecastAccuracy: async () => data, gaugeAccuracy: (no: string) => gaugeAccuracy(no) } }));

import { heatBand, missPhrase, missText, mountAccuracy, shownMiss } from '../src/client/pages/accuracy.ts';
import { niceStep } from '../src/client/daychart.ts';
import { matchRoute } from '../src/client/router.ts';

const ctx = { config: () => null, openChat: () => {}, setTitle: () => {}, previousPath: () => null };
const flush = () => new Promise((r) => setTimeout(r, 10));
const mount = async (search = '') => {
  const page = mountAccuracy(document.body, matchRoute('/accuracy', search), ctx);
  await flush();
  return page;
};
const click = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!.click();

beforeEach(() => history.replaceState(null, '', '/accuracy'));
afterEach(() => {
  document.body.replaceChildren();
  gaugeAccuracy.mockClear();
});

it('words misses plainly', () => {
  expect([missText(0.002), missText(0.07), missText(-0.4), missText(1.234)]).toEqual(['under 1 cm', '7 cm', '40 cm', '1.23 m']);
  expect([missPhrase(0.15), missPhrase(-0.08), missPhrase(0)]).toEqual(['15 cm too high', '8 cm too low', 'spot on']);
  // Shown as 1.10 m and 1.88 m (toFixed rounds 1.105 down).
  expect(missPhrase(shownMiss(1.105, 1.876))).toBe('78 cm too low');
  expect([niceStep(0.3), niceStep(1), niceStep(4)].map((s) => Number(s.toFixed(3)))).toEqual([0.1, 0.5, 1]);
});

it('heats up with the size of the miss, high or low, in step with the centimetres shown', () => {
  expect([0, 0.054, 0.056, -0.1, 0.11, 0.2, -0.4, 0.41, 2].map(heatBand)).toEqual([1, 1, 2, 2, 3, 3, 4, 5, 5]);
});

it('opens on the 10am level, with the biggest miss first and charted', async () => {
  const page = await mount();
  expect([...document.querySelectorAll('.acc-big')].map((e) => e.textContent)).toEqual(['7 cm typical miss', '8 cm typical miss']);
  expect([...document.querySelectorAll('.acc-page > * .link-btn')].map((b) => b.textContent)).toEqual(['Nith at Big', 'Nith at Small']);
  expect([...document.querySelectorAll('td')].map((e) => e.textContent)).toContain('Neither way');
  expect(gaugeAccuracy).toHaveBeenCalledWith('2');
  expect(document.querySelector('.acc-gauge')!.textContent).toContain('15 cm too high');
  page.destroy?.();
});

it('switches to the day’s peak and keeps the choice, and a picked gauge, in the address', async () => {
  const page = await mount();
  click('Day’s highest level');
  click('Nith at Small');
  await flush();
  expect(document.querySelector('.acc-big')!.textContent).toBe('6 cm typical miss');
  expect(document.querySelectorAll('.acc-card')).toHaveLength(1);
  expect(document.querySelector('.acc-gauge')!.textContent).toContain('10 cm too low');
  expect(gaugeAccuracy).toHaveBeenLastCalledWith('1');
  expect(location.search).toBe('?against=peak&gauge=1');
  page.destroy?.();
});

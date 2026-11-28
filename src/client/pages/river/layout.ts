// River page layout: the phone and one-screen media queries and the phone panels.

import { ICONS } from '../../icons.ts';

/** Phones: one screen led by the gauge board, the rest on swipeable panels (styles.css, .river-phone). */
export const PHONE = window.matchMedia('(max-width: 599px)');
export const PANELS = [
  ['scale', 'Scale', ICONS.gauge],
  ['level', 'Level', ICONS.trend],
  ['weather', 'Weather', ICONS.rain],
  ['access', 'Access', ICONS.map],
  ['reports', 'Reports', ICONS.people],
] as const;

/** The one-screen desktop layout's media query; keep in step with styles.css (.river-dash). */
export const ONE_SCREEN = window.matchMedia('(min-width: 1280px) and (min-height: 720px)');
/** Smallest scale the one-screen layout shrinks to; below it the page scrolls instead. */
export const MIN_ZOOM = 0.7;

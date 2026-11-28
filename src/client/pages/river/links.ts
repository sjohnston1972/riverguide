// River page links: Where's the Water, its calibration graphs, and the report form.

import { h, safeUrl } from '../../dom.ts';
import { WTW_URL } from '../../labels.ts';

/** Jumps to the community panel and opens its report form. */
export function calibrationLink(): HTMLElement {
  const a = h('a', { href: '#report' }, 'Please help provide calibration data');
  a.addEventListener('click', (e) => {
    const panel = document.getElementById('report');
    if (!panel) return;
    e.preventDefault();
    panel.dispatchEvent(new CustomEvent('rg:open-report'));
    // A scroll asked for from script is smooth whatever the reader's settings say, so ask them here.
    panel.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    panel.focus({ preventScroll: true });
  });
  return a;
}

/** " See the calibration graph." linking to Where's the Water's rivermap.org graph for this gauge. */
export function graphLink(url: string | null): (string | HTMLElement)[] {
  const href = safeUrl(url);
  return href ? [' See the ', h('a', { href, target: '_blank', rel: 'noopener' }, 'calibration graph'), '.'] : [];
}

export function wtwLink(): HTMLElement {
  return h('a', { href: WTW_URL, target: '_blank', rel: 'noopener' }, "Where's the Water");
}

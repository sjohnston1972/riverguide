// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

it('in the installed app, Back from the guard keeps the filters chosen since', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('standalone'), addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(history, 'length', { configurable: true, get: () => 1 });
  // History's own replaceState, past the guard's wrapper: what the browser holds for an entry.
  const browserReplace = History.prototype.replaceState.bind(history);
  browserReplace(null, '', '/');
  const { startBackGuard } = await import('../src/client/backguard.ts');
  startBackGuard();
  // The router listens after the guard (main.ts starts the guard first).
  const seen: string[] = [];
  window.addEventListener('popstate', () => seen.push(location.pathname + location.search));

  // First tap adds the guard entry above the list; then the filters change, rewriting it.
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(history.state).toMatchObject({ rgGuard: true });
  history.replaceState(history.state, '', '/?region=North+East&gmin=3');

  // Back: the browser shows the base entry, still at the address it had before the filters changed.
  browserReplace({ rgBase: true }, '', '/');
  window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));

  expect(seen).toEqual(['/?region=North+East&gmin=3']);
  expect(history.state).toMatchObject({ rgBase: true });
  expect(document.querySelector('.toast')?.textContent).toBe('Swipe back again to close River Guide');
});

// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { navigate } from '../src/client/router.ts';

const m = vi.hoisted(() => {
  let showAbout!: () => void;
  const aboutReady = new Promise<void>((resolve) => { showAbout = resolve; });
  return { list: vi.fn(() => ({ update: vi.fn(() => true) })), about: vi.fn(), aboutReady, showAbout };
});

vi.mock('../src/client/api.ts', () => ({ api: { config: async () => ({ chat_enabled: false }) } }));
vi.mock('../src/client/disclaimer.ts', () => ({ requireTerms: vi.fn() }));
vi.mock('../src/client/pages/list.ts', () => ({ mountList: m.list }));
vi.mock('../src/client/pages/about.ts', async () => {
  await m.aboutReady;
  return { mountAbout: m.about };
});

it('keeps the list and map together and ignores a superseded lazy route', async () => {
  history.replaceState(null, '', '/');
  await import('../src/client/main.ts');
  await vi.dynamicImportSettled();
  expect(m.list).toHaveBeenCalledTimes(1);

  navigate('/map');
  expect(m.list.mock.results[0].value.update).toHaveBeenCalledWith({ name: 'map', search: '' });
  expect(m.list).toHaveBeenCalledTimes(1);

  navigate('/about');
  navigate('/');
  m.showAbout();
  await vi.dynamicImportSettled();
  expect(m.about).not.toHaveBeenCalled();
  expect(m.list).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[aria-current="page"]')?.textContent).toBe('Rivers');
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCtx } from '../src/client/main.ts';
import { mountAbout } from '../src/client/pages/about.ts';
import { initTheme, themeToggle } from '../src/client/theme.ts';

describe('terms dialog focus (#108)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.replaceChildren();
  });

  it('focuses the heading at the top of the dialog instead of the tick box at the bottom', async () => {
    vi.resetModules();
    const { requireTerms } = await import('../src/client/disclaimer.ts');
    requireTerms();
    const dialog = document.querySelector<HTMLDialogElement>('dialog.terms')!;
    const title = dialog.querySelector<HTMLElement>('#terms-title')!;
    const tick = dialog.querySelector<HTMLInputElement>('#terms-accept')!;
    expect(title.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(title);
    expect(document.activeElement).not.toBe(tick);
    dialog.remove();
  });
});

describe('about page cold-load hash scroll and outlook count (#108)', () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.append(host);
    history.replaceState(null, '', '/about#feedback');
  });

  afterEach(() => {
    host.remove();
    history.replaceState(null, '', '/');
    vi.useRealTimers();
  });

  it('scrolls to #feedback once /api/config reveals it on a cold load', () => {
    let cfg: ReturnType<AppCtx['config']> = null;
    const ctx: AppCtx = { config: () => cfg, openChat: () => undefined, setTitle: () => undefined, previousPath: () => null };
    const page = mountAbout(host, ctx);
    const feedback = host.querySelector<HTMLElement>('#feedback')!;
    const scrollIntoView = vi.fn();
    feedback.scrollIntoView = scrollIntoView;

    // Still hidden before config arrives: do not scroll yet.
    expect(feedback.hidden).toBe(true);
    vi.advanceTimersByTime(50);
    expect(scrollIntoView).not.toHaveBeenCalled();

    // Config arrives enabling feedback: section becomes visible and scrolls into view once.
    cfg = { chat_enabled: false, community_enabled: true, feedback_enabled: true, turnstile_site_key: null, show_full_guide_text: false };
    document.dispatchEvent(new CustomEvent('rg:config'));
    vi.advanceTimersByTime(50);
    expect(feedback.hidden).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    // Subsequent config events do not re-scroll.
    document.dispatchEvent(new CustomEvent('rg:config'));
    vi.advanceTimersByTime(50);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    page.destroy?.();
  });

  it('states the updated outlook gauge count', () => {
    const ctx: AppCtx = { config: () => null, openChat: () => undefined, setTitle: () => undefined, previousPath: () => null };
    const page = mountAbout(host, ctx);
    expect(host.textContent).toContain('For about 175 gauges');
    expect(host.textContent).not.toContain('For about 110 gauges');
    page.destroy?.();
  });

  it('explains estimated bands and outlined pills in "Where the paddling bands come from" (#85)', () => {
    const ctx: AppCtx = { config: () => null, openChat: () => undefined, setTitle: () => undefined, previousPath: () => null };
    const page = mountAbout(host, ctx);
    const basis = host.querySelector('.basis-list')!;
    expect(basis.textContent).toMatch(/estimate/i);
    expect(basis.textContent).toMatch(/how often.*gauge reaches each level/i);
    expect(basis.textContent).toMatch(/outlined pill/i);
    expect(basis.querySelector('.pill-estimate')).not.toBeNull();
    page.destroy?.();
  });
});

describe('theme-color meta tags (#108)', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.head.replaceChildren();
    for (const [media, color] of [
      ['(prefers-color-scheme: light)', '#eef3f1'],
      ['(prefers-color-scheme: dark)', '#0f1b20'],
    ]) {
      const m = document.createElement('meta');
      m.name = 'theme-color';
      m.media = media;
      m.content = color;
      document.head.append(m);
    }
  });

  it('updates every theme-color meta tag when toggled', () => {
    initTheme();
    const btn = themeToggle();
    btn.click();
    const colors = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute('content'));
    expect(colors).toEqual(['#0f1b20', '#0f1b20']);
    btn.click();
    const lightColors = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute('content'));
    expect(lightColors).toEqual(['#eef3f1', '#eef3f1']);
  });
});

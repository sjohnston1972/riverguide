// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/client/api.ts';
import { communityPanel } from '../src/client/community.ts';
import { feedbackForm } from '../src/client/feedback.ts';
import { TurnstileWidget } from '../src/client/turnstile.ts';
import type { CommunityReport, CommunityReports } from '../src/shared/types.ts';

function report(id: string, over: Partial<CommunityReport> = {}): CommunityReport {
  return {
    id,
    verdict: 'good',
    level: 0.9,
    station_no: '14888',
    gauge_name: 'Etive',
    paddled_at: '2026-10-10T11:00:00.000Z',
    note: 'Clean lines',
    created_at: '2026-10-10T12:00:00.000Z',
    agrees: 1,
    disagrees: 0,
    mine: false,
    my_vote: 0,
    ...over,
  };
}

function reportsData(list: CommunityReport[], over: Partial<CommunityReports> = {}): CommunityReports {
  return {
    enabled: true,
    verified: true,
    band: null,
    progress: { reports: list.length, people: 1, days: 1, need: { reports: 5, people: 3, days: 2 } },
    reports: list,
    ...over,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete window.turnstile;
});

describe('TurnstileWidget', () => {
  it('removes the rendered widget and rejects pending tokens on destroy', async () => {
    const remove = vi.fn();
    const render = vi.fn(() => 'w-1');
    window.turnstile = { render, reset: vi.fn(), remove };
    const box = document.createElement('div');
    const widget = new TurnstileWidget(box, 'site-key');
    const pending = widget.token();
    await flush();
    expect(render).toHaveBeenCalledTimes(1);

    widget.destroy();
    await expect(pending).rejects.toThrow('Cancelled');
    expect(remove).toHaveBeenCalledWith('w-1');
  });
});

describe('communityPanel', () => {
  it('keeps an open form intact when a flash clears or Show all reports is clicked, and keeps tsBox stable', async () => {
    vi.useFakeTimers();
    const list = [
      report('r1', { mine: false, note: 'First' }),
      report('r2'),
      report('r3'),
      report('r4'),
      report('r5'),
    ];
    vi.spyOn(api, 'flag').mockRejectedValue(new Error('Too many flags'));

    const panel = communityPanel({
      slug: 'river-etive',
      gaugeName: 'Etive',
      siteKey: () => null,
      data: Promise.resolve(reportsData(list)),
      onChange: vi.fn(),
    });
    document.body.append(panel.el);
    await vi.advanceTimersByTimeAsync(0);

    const tsBox = panel.el.querySelector('.community-check')!;
    expect(tsBox.parentElement).toBe(panel.el);

    // Open the form and fill in verdict + note.
    panel.el.querySelector<HTMLButtonElement>('.btn-outline')!.click();
    const form = panel.el.querySelector('form')!;
    const goodBtn = form.querySelector<HTMLButtonElement>('.v-btn-good')!;
    const note = form.querySelector<HTMLTextAreaElement>('textarea')!;
    goodBtn.click();
    note.value = 'Great level today';

    // Triggering a failed Report note displays the error in flash without wiping the form.
    const flagBtn = [...panel.el.querySelectorAll<HTMLButtonElement>('.link-btn')].find((b) => b.textContent === 'Report note')!;
    flagBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(flagBtn.disabled).toBe(false);
    expect(panel.el.querySelector('.notice-ok')?.textContent).toBe('Too many flags');
    expect(panel.el.querySelector('form')).toBe(form);
    expect(note.value).toBe('Great level today');
    expect(goodBtn.getAttribute('aria-pressed')).toBe('true');

    // Clicking "Show all 5 reports" keeps the form intact too.
    const moreBtn = [...panel.el.querySelectorAll<HTMLButtonElement>('.link-btn')].find((b) => b.textContent?.includes('Show all'))!;
    moreBtn.click();
    expect(panel.el.querySelectorAll('.report')).toHaveLength(5);
    expect(panel.el.querySelector('form')).toBe(form);
    expect(note.value).toBe('Great level today');

    // After 6 seconds the flash clears without rebuilding the form or moving tsBox.
    await vi.advanceTimersByTimeAsync(6000);
    expect(panel.el.querySelector<HTMLElement>('.notice-ok')?.hidden).toBe(true);
    expect(panel.el.querySelector('form')).toBe(form);
    expect(note.value).toBe('Great level today');
    expect(tsBox.parentElement).toBe(panel.el);

    panel.destroy();
    panel.el.remove();
  });

  it('disables Delete while pending so a double-click only deletes once', async () => {
    let resolveDelete!: () => void;
    const delSpy = vi.spyOn(api, 'deleteReport').mockImplementation(
      () => new Promise((resolve) => (resolveDelete = () => resolve({ ok: true }))),
    );
    vi.spyOn(api, 'reports').mockResolvedValue(reportsData([]));

    const panel = communityPanel({
      slug: 'river-etive',
      gaugeName: 'Etive',
      siteKey: () => null,
      data: Promise.resolve(reportsData([report('mine-1', { mine: true })])),
      onChange: vi.fn(),
    });
    document.body.append(panel.el);
    await flush();

    const delBtn = [...panel.el.querySelectorAll<HTMLButtonElement>('.link-btn')].find((b) => b.textContent === 'Delete')!;
    delBtn.click();
    expect(delBtn.disabled).toBe(true);
    delBtn.click();
    expect(delSpy).toHaveBeenCalledTimes(1);

    resolveDelete();
    await flush();
    expect(panel.el.querySelectorAll('.report')).toHaveLength(0);

    panel.destroy();
    panel.el.remove();
  });

  it('removes its Turnstile widget on destroy', async () => {
    const remove = vi.fn();
    const render = vi.fn((_el: HTMLElement, opts: { callback: (t: string) => void }) => {
      queueMicrotask(() => opts.callback('tok'));
      return 'w-community';
    });
    window.turnstile = { render, reset: vi.fn(), remove };
    vi.spyOn(api, 'verifyDevice').mockResolvedValue({ ok: true });
    vi.spyOn(api, 'flag').mockResolvedValue({ ok: true });

    const panel = communityPanel({
      slug: 'river-etive',
      gaugeName: 'Etive',
      siteKey: () => 'site-key',
      data: Promise.resolve(reportsData([report('r1')], { verified: false })),
      onChange: vi.fn(),
    });
    document.body.append(panel.el);
    await flush();

    const flagBtn = [...panel.el.querySelectorAll<HTMLButtonElement>('.link-btn')].find((b) => b.textContent === 'Report note')!;
    flagBtn.click();
    await flush();
    expect(render).toHaveBeenCalledTimes(1);

    panel.destroy();
    expect(remove).toHaveBeenCalledWith('w-community');
    panel.el.remove();
  });
});

describe('feedbackForm', () => {
  it('removes its Turnstile widget after sending and on destroy', async () => {
    const remove = vi.fn();
    const render = vi.fn((_el: HTMLElement, opts: { callback: (t: string) => void }) => {
      queueMicrotask(() => opts.callback('tok'));
      return 'w-feedback';
    });
    window.turnstile = { render, reset: vi.fn(), remove };
    vi.spyOn(api, 'sendFeedback').mockResolvedValue({ ok: true });

    const fb = feedbackForm({ siteKey: () => 'site-key', previousPath: () => '/' });
    document.body.append(fb.el);
    fb.el.querySelector<HTMLButtonElement>('.verdict')!.click();
    fb.el.querySelector<HTMLTextAreaElement>('textarea')!.value = 'Something broke on Etive';
    fb.el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    expect(render).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('w-feedback');
    fb.destroy();
    fb.el.remove();
  });
});

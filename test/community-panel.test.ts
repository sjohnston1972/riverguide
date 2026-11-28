// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityReports } from '../src/shared/types.ts';

const m = vi.hoisted(() => ({
  verifyDevice: vi.fn(async (_token: string | null) => ({ ok: true })),
  vote: vi.fn(async () => ({ report: {} })),
  reports: vi.fn(),
  keys: [] as string[],
}));

vi.mock('../src/client/api.ts', async (original) => ({
  ...(await original<typeof import('../src/client/api.ts')>()),
  api: { verifyDevice: m.verifyDevice, vote: m.vote, reports: m.reports },
}));
vi.mock('../src/client/turnstile.ts', () => ({
  TurnstileWidget: class {
    constructor(_el: HTMLElement, siteKey: string) {
      m.keys.push(siteKey);
    }
    token = async () => 'token-1';
  },
}));

import { communityPanel } from '../src/client/community.ts';

const reports = (): CommunityReports => ({
  reports: [
    { id: 'r1', station_no: 'G1', gauge_name: 'Test Bridge', paddled_at: '2026-11-27T11:00:00Z', level: 0.8, verdict: 'good', note: null, created_at: '2026-11-27T12:00:00Z', agrees: 0, disagrees: 0, my_vote: 0, mine: false },
  ],
  band: null,
  progress: { reports: 1, people: 1, days: 1, need: { reports: 5, people: 3, days: 2 } },
  verified: false,
  enabled: true,
});

describe('communityPanel', () => {
  beforeEach(() => {
    m.verifyDevice.mockClear();
    m.keys.length = 0;
    m.reports.mockImplementation(async () => reports());
  });

  it('reads the Turnstile key when a vote needs it, not when the panel is drawn', async () => {
    // A direct link to a river: the panel is drawn before /api/config has answered.
    let key: string | null = null;
    const panel = communityPanel({ slug: 'test', gaugeName: 'Test Bridge', siteKey: () => key, data: Promise.resolve(reports()), onChange: () => undefined }).el;
    await vi.waitFor(() => expect(panel.querySelector('.vote')).not.toBeNull());
    key = 'site-key';
    panel.querySelector<HTMLButtonElement>('.vote')!.click();
    await vi.waitFor(() => expect(m.verifyDevice).toHaveBeenCalled());
    expect(m.keys).toEqual(['site-key']);
    expect(m.verifyDevice).toHaveBeenCalledWith('token-1');
  });

  it('skips the check when the site has no key', async () => {
    const panel = communityPanel({ slug: 'test', gaugeName: null, siteKey: () => null, data: Promise.resolve(reports()), onChange: () => undefined }).el;
    await vi.waitFor(() => expect(panel.querySelector('.vote')).not.toBeNull());
    panel.querySelector<HTMLButtonElement>('.vote')!.click();
    await vi.waitFor(() => expect(m.verifyDevice).toHaveBeenCalledWith(null));
    expect(m.keys).toEqual([]);
  });
});

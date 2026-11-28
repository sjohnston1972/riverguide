import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/client/api.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('graph data cache', () => {
  it.each(['history', 'rain'] as const)('reuses %s by gauge and period for one minute', async (kind) => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const first = await api[kind]('test-a', 'P2D');
    await api[kind]('test-a', 'P7D');
    await api[kind]('test-b', 'P2D');
    expect(await api[kind]('test-a', 'P2D')).toBe(first);
    expect(fetch).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60_000);
    expect(await api[kind]('test-a', 'P2D')).not.toBe(first);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('retries failed and unavailable history and honours an abort on cache hits', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ unavailable: true }))
      .mockResolvedValueOnce(Response.json({ points: [] }));
    vi.stubGlobal('fetch', fetch);
    await expect(api.history('retry', 'P2D')).rejects.toThrow('offline');
    await expect(api.history('retry', 'P2D')).resolves.toMatchObject({ unavailable: true });
    await expect(api.history('retry', 'P2D')).resolves.toMatchObject({ points: [] });
    await expect(api.history('retry', 'P2D', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

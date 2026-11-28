import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, filtersFromQuery, filtersToQuery } from '../src/client/filters.ts';

describe('filters URL serialisation', () => {
  it('applies the personal favourites default only to the bare URL', () => {
    expect(filtersFromQuery('', false).fav).toBe(false);
    expect(filtersFromQuery('', true).fav).toBe(true);
    // Shared link without `fav` must not inherit a recipient's favourites default.
    expect(filtersFromQuery('?status=runnable', true)).toMatchObject({ status: 'runnable', fav: false });
    expect(filtersFromQuery('?region=West+Highlands', true)).toMatchObject({ region: 'West Highlands', fav: false });
    expect(filtersFromQuery('?rise=1', true)).toMatchObject({ rise: true, fav: false });
    // Explicit `fav` still wins either way.
    expect(filtersFromQuery('?status=runnable&fav=1', false).fav).toBe(true);
    expect(filtersFromQuery('?status=runnable&fav=0', true).fav).toBe(false);
    expect(filtersFromQuery('?fav=0', true).fav).toBe(false);
    expect(filtersFromQuery('?fav=1', false).fav).toBe(true);
  });

  it('writes fav explicitly whenever any other filter is set, so shared links mean the same thing to every recipient', () => {
    const senderNoFavs = filtersToQuery({ ...DEFAULT_FILTERS, status: 'runnable', fav: false }, false);
    expect(senderNoFavs).toBe('?status=runnable&fav=0');
    expect(filtersFromQuery(senderNoFavs, true)).toMatchObject({ status: 'runnable', fav: false });

    const senderWithFavs = filtersToQuery({ ...DEFAULT_FILTERS, status: 'runnable', fav: true }, true);
    expect(senderWithFavs).toBe('?status=runnable&fav=1');
    expect(filtersFromQuery(senderWithFavs, false)).toMatchObject({ status: 'runnable', fav: true });

    // Bare home URL stays clean when fav matches the device default.
    expect(filtersToQuery({ ...DEFAULT_FILTERS, fav: false }, false)).toBe('');
    expect(filtersToQuery({ ...DEFAULT_FILTERS, fav: true }, true)).toBe('');
    expect(filtersToQuery({ ...DEFAULT_FILTERS, fav: false }, true)).toBe('?fav=0');
    expect(filtersToQuery({ ...DEFAULT_FILTERS, fav: true }, false)).toBe('?fav=1');
  });
});

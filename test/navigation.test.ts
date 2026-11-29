// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { goBackTo, navigate, type Route } from '../src/client/router.ts';

const toList = (r: Route) => r.name === 'list' || r.name === 'map';

beforeEach(() => history.replaceState(null, '', '/'));

describe('a link back to the page this one was opened from', () => {
  it('goes Back when that page is the one behind', () => {
    history.replaceState(null, '', '/?region=North+East');
    navigate('/river/test');
    expect(history.state).toMatchObject({ back: '/?region=North+East' });
    const back = vi.spyOn(history, 'back').mockImplementation(() => undefined);
    try {
      expect(goBackTo(toList)).toBe(true);
      expect(back).toHaveBeenCalledTimes(1);
    } finally {
      back.mockRestore();
    }
  });

  it('matches the list however its address is written', () => {
    history.replaceState(null, '', '/map?fav=0');
    navigate('/river/test');
    const back = vi.spyOn(history, 'back').mockImplementation(() => undefined);
    try {
      expect(goBackTo((r) => r.name === 'map' && r.search === '?fav=0')).toBe(true);
    } finally {
      back.mockRestore();
    }
  });

  it('navigates as usual otherwise', () => {
    navigate('/releases');
    navigate('/river/test');
    const back = vi.spyOn(history, 'back').mockImplementation(() => undefined);
    try {
      expect(goBackTo(toList)).toBe(false);
      // Opened straight onto the page: nothing of ours behind it.
      history.replaceState(null, '', '/river/test');
      expect(goBackTo(toList)).toBe(false);
      expect(back).not.toHaveBeenCalled();
    } finally {
      back.mockRestore();
    }
  });
});

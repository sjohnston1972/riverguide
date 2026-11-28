import { expect, it } from 'vitest';
import { ipHash, ipNetwork } from '../src/worker/guard.ts';

it('uses the same network and hash for rotating IPv6 addresses within a /64', async () => {
  const first = '2001:0DB8:0:12:abcd:0:0:1';
  const second = '2001:db8:0:12::abcd';
  expect(ipNetwork(first)).toBe('2001:db8:0:12::/64');
  expect(ipNetwork(second)).toBe(ipNetwork(first));
  expect(await ipHash('secret', first)).toBe(await ipHash('secret', second));
  expect(await ipHash('secret', '2001:db8:0:13::1')).not.toBe(await ipHash('secret', first));
  expect(ipNetwork('::ffff:192.0.2.1')).toBe('192.0.2.1');
  expect(ipNetwork('192.0.2.1')).toBe('192.0.2.1');
});

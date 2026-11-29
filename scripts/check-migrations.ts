// Run by `npm run deploy` before `wrangler deploy`: refuses to deploy while any D1 migration in
// migrations/ hasn't been applied to the live database, so code never goes out ahead of the schema
// it needs. Apply them first with: npx wrangler d1 migrations apply riverguide --remote
// It also stops if wrangler can't say (offline, logged out): better no deploy than an unchecked one.

import { spawnSync } from 'node:child_process';

const r = spawnSync('npx', ['wrangler', 'd1', 'migrations', 'list', 'riverguide', '--remote'], { encoding: 'utf8', shell: process.platform === 'win32' });
const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
if (r.status === 0 && /No migrations to apply/i.test(out)) {
  console.log('D1: every migration is applied to the live database.');
  process.exit(0);
}
console.error(out.replace(/^.*Assertion failed.*$/gm, '').trim());
console.error(
  r.status === 0
    ? '\nNot deploying: the migrations above are not applied to the live database yet.\nApply them first: npx wrangler d1 migrations apply riverguide --remote'
    : '\nNot deploying: could not check the live database for unapplied migrations (see above).',
);
process.exit(1);

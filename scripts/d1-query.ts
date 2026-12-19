// Runs a read-only query on the D1 database through wrangler, for the report scripts:
// production, or the local dev database with --local.

import { execSync } from 'node:child_process';

export const where = process.argv.includes('--local') ? '--local' : '--remote';

export function d1Query<T>(sql: string): T[] {
  const out = execSync(`npx wrangler d1 execute riverguide ${where} --json --command "${sql.replace(/\s+/g, ' ').trim()}"`, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024,
  });
  return (JSON.parse(out) as Array<{ results: T[] }>)[0].results;
}

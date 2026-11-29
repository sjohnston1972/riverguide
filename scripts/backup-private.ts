// Backs up data/private (gitignored here: guidebook source text, enrichment cache, SEPA and rain
// caches, seed SQL) to the private GitHub repo sjohnston1972/riverguide-private. data/private is its
// own git repository; this commits whatever changed and pushes it. Run it after a data rebuild.
//
// Left out (data/private/.gitignore): secrets and infrastructure config that happen to sit there
// (turnstile.json, tunnel and Access app exports), and the dev-server logs.
//
// Usage: npm run backup:private

import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';

const DIR = 'data/private';
const REMOTE = 'https://github.com/sjohnston1972/riverguide-private.git';
const IGNORE = `# Never backed up: secrets and infrastructure config, and throwaway dev-server logs.
turnstile.json
tunnel-config-*.json
access-app-*.json
dev-*.log
.env*
*.pem
*.key
`;

const git = (...args: string[]) => execFileSync('git', ['-C', DIR, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

if (!existsSync(`${DIR}/.git`)) {
  git('init', '-b', 'main');
  git('remote', 'add', 'origin', REMOTE);
}
writeFileSync(`${DIR}/.gitignore`, IGNORE);
git('add', '-A');
if (!git('status', '--porcelain')) {
  console.log('data/private: nothing changed since the last backup');
} else {
  git('commit', '-q', '-m', `Backup ${new Date().toISOString().slice(0, 10)}`);
  console.log(git('log', '-1', '--stat', '--format=%h %s').split('\n').slice(-1)[0]);
}
git('push', '-q', '-u', 'origin', 'main');
console.log(`pushed to ${REMOTE}`);

// npm run backfill [-- --replay <dir>]
// Fills the database from GitHub with the App's token, or GITHUB_TOKEN when
// there is no App, then reads the history (every merged PR and release).
// With --replay, from responses recorded by
// scripts/record-github.sh instead (no GitHub access needed).

import { githubAccess, loadConfig } from '../config/config.js';
import { openDb } from '../db/client.js';
import { createAppClient, createTokenClient, type GitHubApi, replayClient } from '../github/client.js';
import { readHistory } from '../sync/history.js';
import { backfill } from '../sync/sync.js';

const config = loadConfig();
const i = process.argv.indexOf('--replay');
let gh: GitHubApi;
if (i > 0) {
  gh = replayClient(process.argv[i + 1]);
} else if (githubAccess(config) === 'app') {
  gh = await createAppClient({
    appId: config.github.appId as string,
    privateKey: config.github.privateKey as string,
    owner: config.repo.owner,
    repo: config.repo.name,
  });
} else if (githubAccess(config) === 'token') {
  gh = await createTokenClient(config.github.token as string);
} else {
  throw new Error('no GitHub access: set the App (GITHUB_APP_ID and its key) or GITHUB_TOKEN, or use --replay');
}
const { db, close } = await openDb(config.databaseUrl);
const ctx = {
  db,
  gh,
  owner: config.repo.owner,
  name: config.repo.name,
  hiddenLabels: config.hiddenLabels,
  projectName: config.project.name,
  log: (m: string, e?: unknown) => console.log(m, e ?? ''),
};
const summary = await backfill(ctx);
console.log(JSON.stringify(summary));
// Then every merged PR and release, for the Releases page (src/sync/history.ts): a few minutes.
console.log(JSON.stringify({ history: await readHistory(ctx) }));
await close();

// npm run backfill [-- --replay <dir>]
// Fills the database from GitHub with the App's token. With --replay, from
// responses recorded by scripts/record-github.sh instead (no App needed).

import { loadConfig } from '../config/config.js';
import { openDb } from '../db/client.js';
import { createAppClient, type GitHubApi, replayClient } from '../github/client.js';
import { backfill } from '../sync/sync.js';

const config = loadConfig();
const i = process.argv.indexOf('--replay');
let gh: GitHubApi;
if (i > 0) {
  gh = replayClient(process.argv[i + 1]);
} else {
  if (!config.github.appId || !config.github.privateKey)
    throw new Error('GITHUB_APP_ID and the private key are needed');
  gh = await createAppClient({
    appId: config.github.appId,
    privateKey: config.github.privateKey,
    owner: config.repo.owner,
    repo: config.repo.name,
  });
}
const { db, close } = await openDb(config.databaseUrl);
const summary = await backfill({
  db,
  gh,
  owner: config.repo.owner,
  name: config.repo.name,
  hiddenLabels: config.hiddenLabels,
  log: (m, e) => console.log(m, e ?? ''),
});
console.log(JSON.stringify(summary));
await close();

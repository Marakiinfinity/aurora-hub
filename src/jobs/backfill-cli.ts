// npm run backfill [-- --replay <dir>]
// Fills the database from GitHub with the App's token, or GITHUB_TOKEN when
// there is no App. With --replay, from responses recorded by
// scripts/record-github.sh instead (no GitHub access needed).

import { githubAccess, loadConfig } from '../config/config.js';
import { openDb } from '../db/client.js';
import { createAppClient, createTokenClient, type GitHubApi, replayClient } from '../github/client.js';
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
const summary = await backfill({
  db,
  gh,
  owner: config.repo.owner,
  name: config.repo.name,
  hiddenLabels: config.hiddenLabels,
  projectName: config.project.name,
  log: (m, e) => console.log(m, e ?? ''),
});
console.log(JSON.stringify(summary));
await close();

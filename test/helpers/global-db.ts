// Vitest's global setup: migrates one database for the whole run, before any
// worker starts. Migrating from nothing took 1 to 3 s per test file on CI's
// 2-CPU runners, two workers at a time, and the migration tests did it again
// inside a test (twice in one), past the 5 s timeout. Loading a dump costs
// ~0.1 s.

import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { TestProject } from 'vitest/node';
import { migrationsFolder } from '../../src/paths.js';

/**
 * The migrations whose tests need a database migrated up to just before them
 * (`testDbBefore`). Add one here to test what it does to existing rows.
 */
const BEFORE = ['0017_profile-entries', '0020_access-rules', '0022_sign-in-people'];

declare module 'vitest' {
  export interface ProvidedContext {
    /** Where each dump is: `migrated`, and `before:<tag>` for each of BEFORE. */
    dbDumps: Record<string, string>;
  }
}

type Entry = { tag: string };

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const dir = await mkdtemp(join(tmpdir(), 'hub-test-db-'));
  const journal = JSON.parse(await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8'));
  const tags = (journal.entries as Entry[]).map((e) => e.tag);
  const stops = BEFORE.map((tag) => {
    const at = tags.indexOf(tag);
    if (at < 0) throw new Error(`test/helpers/global-db.ts: no migration ${tag}`);
    return { tag, at };
  }).sort((a, b) => a.at - b.at);

  const client = new PGlite();
  const db = drizzle(client);
  const dumps: Record<string, string> = {};
  const dump = async (name: string) => {
    // Without it each copy replays the WAL on load, and sequences resume up
    // to 32 values ahead (access_log's next id was 34 instead of 3).
    await client.query('CHECKPOINT');
    const file = join(dir, `${name.replace(/[^\w-]/g, '_')}.tar`);
    await writeFile(file, Buffer.from(await (await client.dumpDataDir('none')).arrayBuffer()));
    dumps[name] = file;
  };
  // One database, migrated a stretch at a time: each stop is the migrations
  // folder with its journal cut before that tag.
  for (const { tag, at } of stops) {
    const folder = join(dir, `migrations-${tag}`);
    await cp(migrationsFolder, folder, { recursive: true });
    await writeFile(
      join(folder, 'meta/_journal.json'),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, at) }),
    );
    await migrate(db, { migrationsFolder: folder });
    await dump(`before:${tag}`);
  }
  await migrate(db, { migrationsFolder });
  await dump('migrated');
  await client.close();

  project.provide('dbDumps', dumps);
  return () => rm(dir, { recursive: true, force: true });
}

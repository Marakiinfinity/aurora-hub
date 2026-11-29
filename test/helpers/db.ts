import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { inject } from 'vitest';
import { type Db, migrationsFolder } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';

// The databases are migrated once for the whole run (global-db.ts); each
// test loads its own copy of a dump. Outside Vitest (test/e2e/serve.ts, one
// database) there is no dump, and testDb migrates its own.
const loaded = new Map<string, Promise<Blob>>();

function dataDir(name: string): Promise<Blob> {
  const file = inject('dbDumps')[name];
  if (!file) throw new Error(`no database dump ${name}: add its tag to BEFORE in test/helpers/global-db.ts`);
  let dump = loaded.get(name);
  if (!dump) {
    dump = readFile(file).then((bytes) => new Blob([bytes]));
    loaded.set(name, dump);
  }
  return dump;
}

/** A fresh in-memory Postgres with the real migrations applied. */
export async function testDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  let client: PGlite;
  if (process.env.VITEST) {
    client = new PGlite({ loadDataDir: await dataDir('migrated') });
  } else {
    client = new PGlite();
    await migrate(drizzle(client), { migrationsFolder });
  }
  const db = drizzle(client, { schema });
  return { db: db as unknown as Db, close: () => client.close() };
}

/**
 * A fresh in-memory Postgres migrated up to just before the migration `tag`,
 * to test what that migration does to existing rows: fill it, then
 * `migrateRest`.
 */
export async function testDbBefore(tag: string): Promise<{ client: PGlite; migrateRest: () => Promise<void> }> {
  const client = new PGlite({ loadDataDir: await dataDir(`before:${tag}`) });
  const migrateRest = async () => {
    await migrate(drizzle(client), { migrationsFolder });
  };
  return { client, migrateRest };
}

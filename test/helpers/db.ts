import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { type Db, migrationsFolder } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';

// Booting PGlite costs ~0.5 s and most of the suite's time went there. Loading
// a data directory costs ~0.1 s: each test file migrates one database, dumps
// it, and every test starts from its own copy of the dump.
let migrated: Promise<File | Blob> | undefined;

function migratedDataDir(): Promise<File | Blob> {
  migrated ??= (async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder });
    // Without it each copy replays the WAL on load, and sequences resume up
    // to 32 values ahead (access_log's next id was 34 instead of 3).
    await client.query('CHECKPOINT');
    const dump = await client.dumpDataDir('none');
    await client.close();
    return dump;
  })();
  return migrated;
}

/** A fresh in-memory Postgres with the real migrations applied. */
export async function testDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new PGlite({ loadDataDir: await migratedDataDir() });
  const db = drizzle(client, { schema });
  return { db: db as unknown as Db, close: () => client.close() };
}

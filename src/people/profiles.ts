// Someone's Hub name and custom role (src/domain/people.ts): read by every
// page, set from Settings (their own nickname) and from a person's sheet on
// the Team page (a planner: anyone's nickname and custom role). Each change
// a line in the Team page's history. Nothing is written to GitHub.

import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { personProfiles, queueLog } from '../db/schema.js';
import { type CustomRole, nameTakenBy, type PersonProfile } from '../domain/people.js';

export async function loadProfiles(db: Db): Promise<PersonProfile[]> {
  const rows = await db.select().from(personProfiles).orderBy(asc(personProfiles.login));
  return rows.map((r) => ({
    login: r.login,
    nickname: r.nickname,
    customRole: r.customRoleText && r.customRoleIcon ? { text: r.customRoleText, icon: r.customRoleIcon } : null,
  }));
}

/** Whose a change is, in the history: "their" when someone changes their own. */
const whose = (login: string, by: string) => (login === by.toLowerCase() ? 'their' : `${login}'s`);

/**
 * Sets `login`'s nickname (lower case; null clears it). `logins`: everyone
 * the Hub knows, whose logins a nickname may not take. Answers who the name
 * is taken by instead, when someone else answers to it; nothing changes then.
 * Under a lock, so two people can't take the same name at once.
 */
export async function setNickname(
  db: Db,
  login: string,
  nickname: string | null,
  by: string,
  logins: readonly string[],
): Promise<{ takenBy: string } | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('person_profiles', 0))`);
    const rows = await tx.select().from(personProfiles);
    const before = rows.find((r) => r.login === login);
    if (nickname !== null) {
      const taken = nameTakenBy(
        nickname,
        login,
        logins,
        rows.map((r) => ({ login: r.login, nickname: r.nickname, customRole: null })),
      );
      if (taken) return { takenBy: taken };
    }
    if ((before?.nickname ?? null) === nickname) return null;
    await save(tx, login, { nickname }, before, by);
    await tx.insert(queueLog).values({
      by,
      text: nickname ? `set ${whose(login, by)} nickname: ${nickname}` : `cleared ${whose(login, by)} nickname`,
    });
    return null;
  });
}

/** Sets `login`'s custom role (lower case; null clears it). */
export async function setCustomRole(db: Db, login: string, role: CustomRole | null, by: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('person_profiles', 0))`);
    const [before] = await tx.select().from(personProfiles).where(eq(personProfiles.login, login));
    if (
      (before?.customRoleText ?? null) === (role?.text ?? null) &&
      (before?.customRoleIcon ?? null) === (role?.icon ?? null)
    )
      return;
    await save(tx, login, { customRoleText: role?.text ?? null, customRoleIcon: role?.icon ?? null }, before, by);
    await tx.insert(queueLog).values({
      by,
      text: role ? `gave ${login} the custom role ${role.text}` : `removed ${whose(login, by)} custom role`,
    });
  });
}

type Row = typeof personProfiles.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Writes the change over the row as it was; a row left with neither a nickname nor a custom role goes. */
async function save(
  tx: Tx,
  login: string,
  change: Partial<Pick<Row, 'nickname' | 'customRoleText' | 'customRoleIcon'>>,
  before: Row | undefined,
  by: string,
) {
  const next = {
    nickname: before?.nickname ?? null,
    customRoleText: before?.customRoleText ?? null,
    customRoleIcon: before?.customRoleIcon ?? null,
    ...change,
  };
  if (next.nickname === null && next.customRoleText === null) {
    await tx.delete(personProfiles).where(eq(personProfiles.login, login));
    return;
  }
  const at = new Date().toISOString();
  await tx
    .insert(personProfiles)
    .values({ login, ...next, updatedBy: by, updatedAt: at })
    .onConflictDoUpdate({ target: personProfiles.login, set: { ...next, updatedBy: by, updatedAt: at } });
}

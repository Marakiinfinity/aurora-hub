// Whether someone may take an issue: claim it (PUT /api/contribute/claims),
// start it on one of their PCs (POST /api/work/starts), or be offered both
// on the issue's panel (GET /api/issues/:n `claimable`). One rule for the
// three, so the panel never offers what the claim would refuse.

import { areaOpenIn, epicOpenIn, offeredIn } from '../access/access.js';
import { isEpic } from '../widgets/epics.js';
import { namedFor, type Snapshot } from '../widgets/model.js';
import type { WidgetService } from '../widgets/service.js';

export type TakeCheck = { ok: 'mine' | 'free' } | { code: 404 | 409; error: string };

/**
 * Whether `me` may take issue `n`: theirs already (`mine`: they claimed it), or theirs to claim
 * (`free`: offered to them, open in a dev's Areas with the team's switch on, highlighted for
 * them by name with nobody on it, or free under an epic (its page's Claim), among what their
 * rule shows); else why not.
 */
export function takeChecker(widgets: Pick<WidgetService, 'current' | 'view'>) {
  return async (n: number, me: string, roles: string[]): Promise<TakeCheck> => {
    const snap = await widgets.current();
    // Already theirs: offered no more, as anything claimed.
    if (snap.claims?.some((c) => c.number === n && c.login.toLowerCase() === me.toLowerCase())) return { ok: 'mine' };
    const seen = (await widgets.view({ login: me, roles })).snap;
    const highlightedFree = (own: Snapshot) => {
      const b = own.board.find((x) => x.number === n);
      return !!b && !isEpic(b) && !b.assignees.length && namedFor(me, own).has(n);
    };
    const takes = (s: Snapshot, own: Snapshot) =>
      offeredIn(me, roles, s).has(n) ||
      areaOpenIn(me, roles, own).has(n) ||
      epicOpenIn(roles, own).has(n) ||
      highlightedFree(own);
    if (takes(snap, seen)) return { ok: 'free' };
    // Someone else's claim took it from their offers: told so, but only if it would be offered to them.
    const unclaim = (s: Snapshot) => ({
      ...s,
      board: s.board.map((x) => (x.number === n ? { ...x, assignees: [] } : x)),
    });
    const claimed = snap.claims?.some((c) => c.number === n);
    if (claimed && takes(unclaim(snap), unclaim(seen))) return { code: 409, error: `#${n} is claimed already` };
    return { code: 404, error: `#${n} is not offered to you` };
  };
}

// Keeps the widget models current. Any change (a webhook handled, a refresh,
// the reconcile) calls schedule(); a short debounce folds bursts into one
// recompute, and each shared widget whose model changed is published on
// `widget:<id>`. For the per-user widgets (`me`, `board`, `today`) the message only
// says "something changed": each connection rebuilds its user's own model
// from the latest snapshot. Each snapshot is also handed to `onSnapshot`
// (the notifications).
//
// What someone sees follows their access (src/access/): with everything,
// the shared models as published; otherwise models built from the snapshot
// as their rule scopes it, once per distinct access per snapshot. A change
// of the rules is published on `widget:access`, for every page to be sent
// its widgets again; a change of what the rules read (an issue's or a PR's
// labels, assignees, the board's QA field, the reviews, the offers, the claims and the
// areas that offer issues) on `widget:scope`,
// for the pages of those who see only some to be sent theirs again: the
// shared models may not change with it.

import {
  type Access,
  type AccessRules,
  accessKey,
  hasOffers,
  resolveAccess,
  scopeSnapshot,
  seesAllShared,
  type Visibility,
  visibilityFor,
} from '../access/access.js';
import { loadAccessRules } from '../access/store.js';
import type { FileConfig } from '../config/config.js';
import { dropSpentOffers } from '../contribute/store.js';
import type { Db } from '../db/client.js';
import { focusItems } from '../domain/priorities.js';
import { dropSpentHighlights } from '../priorities/highlights.js';
import type { Bus } from '../redis.js';
import {
  allPrs,
  buildPerUser,
  buildShared,
  PER_USER_WIDGETS,
  type PerUserWidgetId,
  type PrView,
  SHARED_WIDGETS,
  type SharedWidgetId,
  type Snapshot,
  type WidgetId,
  type WidgetModel,
} from './model.js';
import { buildMyWork, type MyWork } from './my-work.js';
import { findRepoId, loadSnapshot } from './snapshot.js';

export interface WidgetServiceOptions {
  db: Db;
  bus: Bus;
  config: Pick<FileConfig, 'repo' | 'bots'> &
    Partial<Pick<FileConfig, 'staleDays' | 'openPrDays' | 'collisions' | 'founders'>>;
  debounceMs?: number;
  log?: (msg: string, err?: unknown) => void;
  onSnapshot?: (snap: Snapshot) => Promise<void> | void;
  /** Days after which the Hub releases a quiet claim (`writes.claims` on, with the App); null when it doesn't. */
  releaseDays?: number | null;
  /** The founders team's logins (hub.config.yaml `founders.team`), cached: a PR waiting on them is their move. */
  founders?: () => Promise<string[]>;
}

/** Who a model is built for: their login and the roles of their sign-in teams. */
export interface Viewer {
  login: string;
  roles: string[];
  /** A planner viewing as them (src/http/viewer.ts): what is theirs alone stays out. */
  others?: boolean;
}

/** The channel a change of the access rules is published on. */
export const ACCESS_CHANNEL = 'widget:access';
/** The channel a change of what the rules read is published on. */
export const SCOPE_CHANNEL = 'widget:scope';

/** A model without its computedAt, to tell a real change from a recompute. */
export const content = (m: { computedAt?: string }) => JSON.stringify({ ...m, computedAt: undefined });

export class WidgetService {
  private snapshot: Snapshot | null = null;
  private shared = new Map<SharedWidgetId, { model: WidgetModel; key: string }>();
  private perUserKeys = new Map<PerUserWidgetId, string>();
  private repoId: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private rules: AccessRules = { roles: {}, people: {} };
  private rulesKey: string | null = null;
  /** The rules changed and the pages are not told yet: kept until the publish goes through. */
  private accessPending = false;
  /** What the rules read in the last snapshot told about. */
  private scopeKey: string | null = null;
  /** Per access key: the snapshot as it scopes it, and the shared models built from that. */
  /** A reload of the rules under way, which a second ask joins. */
  private reloading: Promise<void> | null = null;
  private scoped = new Map<string, { snap: Snapshot; v: Visibility; models: Map<SharedWidgetId, WidgetModel> }>();

  constructor(private o: WidgetServiceOptions) {}

  /** Something changed: recompute soon. */
  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh().catch((err) => this.o.log?.('widget refresh failed', err));
    }, this.o.debounceMs ?? 150);
  }

  /** Recomputes now; a call during a recompute runs once more after it. */
  async refresh(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.recompute();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async recompute() {
    this.repoId ??= await findRepoId(this.o.db, this.o.config.repo.owner, this.o.config.repo.name);
    // Offers of issues taken or closed since: before the snapshot reads them.
    if (this.repoId != null) {
      await dropSpentOffers(this.o.db, this.repoId);
      await dropSpentHighlights(this.o.db, this.repoId);
    }
    // Unread (no GitHub access, or it failed): nobody gets the founders' moves; the lane still shows.
    const founders = ((await this.o.founders?.().catch(() => [])) ?? []).map((f) => f.toLowerCase());
    const snap: Snapshot = {
      ...(await loadSnapshot(this.o.db, this.repoId, this.o.config, undefined, founders)),
      releaseDays: this.o.releaseDays ?? null,
      founders,
    };
    if (await this.loadRules()) this.accessPending = true;
    this.snapshot = snap;
    this.scoped.clear();
    for (const id of SHARED_WIDGETS) {
      const model = buildShared(id, snap);
      const key = content(model);
      if (this.shared.get(id)?.key === key) continue;
      this.shared.set(id, { model, key });
      await this.o.bus.publish(`widget:${id}`, JSON.stringify(model));
    }
    // What a person's work reads (./my-work.ts), Today and My queue alike;
    // without the descriptions, which it doesn't read. Ages move with the
    // clock too: at most every 10 minutes when nothing else does.
    const work = [
      snap.prs.map(({ body: _, ...p }) => p),
      snap.issues,
      snap.board,
      snap.agents,
      snap.reviewsPosted,
      snap.linkedIssues,
      snap.repo,
      snap.priorities,
      snap.claims,
      snap.offers,
      snap.mergedRecent,
      // A held issue's PR merging moves its claim (./quiet-claims.ts): the planners' Check on the claim.
      snap.assignedMerged,
      // A QA's Fail (Fix what failed) and an agent's draft waiting: Today's Act now (#101, PRs 9b and 10).
      snap.qaReports,
      snap.drafts,
      // Collisions, and those marked seen (./collisions.ts): Today's Act now, My machines and the briefing.
      snap.collisions,
      snap.collisionsSeen,
      // A release published: My PRs names the builds that carry a merge (./my-prs.ts).
      snap.releases.map((r) => [r.tag, r.publishedAt]),
      snap.staleDays,
      snap.openPrDays,
      // Who gets a founder's moves (./my-work.ts).
      snap.founders,
      Math.floor(Date.parse(snap.computedAt) / 600_000),
    ];
    const inputs: Record<PerUserWidgetId, unknown> = { me: work, board: snap.board, today: work };
    for (const id of PER_USER_WIDGETS) {
      const key = JSON.stringify(inputs[id]);
      if (this.perUserKeys.get(id) === key) continue;
      this.perUserKeys.set(id, key);
      await this.o.bus.publish(`widget:${id}`, snap.computedAt);
    }
    // After the models: a page sent its widgets again gets the new ones.
    const scopeKey = JSON.stringify([
      snap.prs.map((p) => [p.number, p.author, p.labels, p.closesIssues, p.refsIssues, p.reviewing, p.founderReview]),
      // A founder sees the PRs waiting on the founders (../access/access.ts).
      snap.founders,
      snap.issues,
      snap.board,
      snap.reviewsPosted,
      snap.linkedIssues,
      snap.crashes,
      // What is offered to whom: a change of Areas offers other issues too.
      snap.offers,
      snap.claims,
      snap.priorities?.areas,
      // An Areas' epics show what sits under them, at the `areas` and `focus` levels.
      snap.priorities?.areaEpics,
      // The Focus in force widens a rule at `focus`: set, ended, or following the next milestone.
      focusItems(snap.priorities?.focus ?? null, snap.milestones ?? [], snap.computedAt),
    ]);
    if (this.accessPending) {
      await this.o.bus.publish(ACCESS_CHANNEL, snap.computedAt);
      this.accessPending = false;
    } else if (this.scopeKey !== null && scopeKey !== this.scopeKey) {
      await this.o.bus.publish(SCOPE_CHANNEL, snap.computedAt);
    }
    this.scopeKey = scopeKey;
    try {
      await this.o.onSnapshot?.(snap);
    } catch (err) {
      this.o.log?.('snapshot listener failed', err);
    }
  }

  private async ready(): Promise<Snapshot> {
    if (!this.snapshot) await this.refresh();
    return this.snapshot as Snapshot;
  }

  /** Reads the rules again; true when they changed since the last read. */
  private async loadRules(): Promise<boolean> {
    const rules = await loadAccessRules(this.o.db);
    const key = JSON.stringify(rules);
    const changed = this.rulesKey !== null && key !== this.rulesKey;
    this.rules = rules;
    this.rulesKey = key;
    return changed;
  }

  /**
   * A planner changed the rules: this process follows them at once, and the
   * next recompute tells every page (and the other processes).
   */
  async applyRules(): Promise<void> {
    await this.loadRules();
    this.scoped.clear();
    this.accessPending = true;
    this.schedule();
  }

  /** Another process saw the rules change: read them again, and build the scoped models anew. */
  async reloadAccess(): Promise<void> {
    // The websocket and the agents' stream both ask on the same message: one read.
    this.reloading ??= (async () => {
      try {
        await this.loadRules();
        this.scoped.clear();
      } finally {
        this.reloading = null;
      }
    })();
    return this.reloading;
  }

  /** What `viewer` sees: everything for a planner, their roles' rule with their exceptions. */
  async accessFor(viewer: Viewer): Promise<Access> {
    await this.ready();
    return resolveAccess(viewer.login, viewer.roles, this.rules);
  }

  /**
   * The latest snapshot as `viewer`'s access scopes it, and the rule to check
   * other reads with; `full` unscoped, for a route that picks from it what a
   * rule of its own lets through (the Test bench's fixes).
   */
  async view(viewer: Viewer): Promise<{ snap: Snapshot; v: Visibility; key: string; full: Snapshot }> {
    const snap = await this.ready();
    const access = await this.accessFor(viewer);
    const key = accessKey(access, hasOffers(access.login, access.roles, snap));
    let s = this.scoped.get(key);
    if (!s) {
      const v = visibilityFor(access, snap);
      s = { snap: scopeSnapshot(snap, v), v, models: new Map() };
      this.scoped.set(key, s);
    }
    return { snap: s.snap, v: s.v, key, full: snap };
  }

  async get(id: WidgetId, viewer: Viewer): Promise<WidgetModel> {
    const { snap, key } = await this.view(viewer);
    if ((PER_USER_WIDGETS as readonly string[]).includes(id)) return buildPerUser(id as PerUserWidgetId, viewer, snap);
    const shared = id as SharedWidgetId;
    if (await this.seesAll(viewer)) return this.shared.get(shared)?.model ?? buildShared(shared, await this.ready());
    const models = this.scoped.get(key)?.models;
    const built = models?.get(shared) ?? buildShared(shared, snap);
    models?.set(shared, built);
    return built;
  }

  /** Whether `viewer` gets the shared models as published, or their own. */
  async seesAll(viewer: Viewer): Promise<boolean> {
    return seesAllShared(await this.accessFor(viewer));
  }

  /** The latest snapshot, whole: for what is not sent to anyone as is (the notifications' tests, the People list). */
  async current(): Promise<Snapshot> {
    return this.ready();
  }

  /** `viewer`'s work (./my-work.ts), from what they may see: `GET /api/me/work` and the pushes. */
  async work(viewer: Viewer): Promise<MyWork & { computedAt: string }> {
    const { snap } = await this.view(viewer);
    return { ...buildMyWork(viewer.login, snap, { roles: viewer.roles }), computedAt: snap.computedAt };
  }

  async prs(viewer: Viewer): Promise<{ computedAt: string; items: PrView[] }> {
    const { snap } = await this.view(viewer);
    return { computedAt: snap.computedAt, items: allPrs(snap) };
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

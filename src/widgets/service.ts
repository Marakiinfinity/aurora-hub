// Keeps the widget models current. Any change (a webhook handled, a refresh,
// the reconcile) calls schedule(); a short debounce folds bursts into one
// recompute, and each shared widget whose model changed is published on
// `widget:<id>`. `widget:me` only says "something changed": each connection
// rebuilds its user's own model from the latest snapshot.

import type { FileConfig } from '../config/config.js';
import type { Db } from '../db/client.js';
import type { Bus } from '../redis.js';
import {
  allPrs,
  buildMe,
  buildShared,
  type PrView,
  SHARED_WIDGETS,
  type SharedWidgetId,
  type Snapshot,
  type WidgetId,
  type WidgetModel,
} from './model.js';
import { findRepoId, loadSnapshot } from './snapshot.js';

export interface WidgetServiceOptions {
  db: Db;
  bus: Bus;
  config: Pick<FileConfig, 'repo' | 'bots'>;
  debounceMs?: number;
  log?: (msg: string, err?: unknown) => void;
}

/** A model without its computedAt, to tell a real change from a recompute. */
const content = (m: { computedAt?: string }) => JSON.stringify({ ...m, computedAt: undefined });

export class WidgetService {
  private snapshot: Snapshot | null = null;
  private shared = new Map<SharedWidgetId, { model: WidgetModel; key: string }>();
  private meKey = '';
  private repoId: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;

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
    const snap = await loadSnapshot(this.o.db, this.repoId, this.o.config);
    this.snapshot = snap;
    for (const id of SHARED_WIDGETS) {
      const model = buildShared(id, snap);
      const key = content(model);
      if (this.shared.get(id)?.key === key) continue;
      this.shared.set(id, { model, key });
      await this.o.bus.publish(`widget:${id}`, JSON.stringify(model));
    }
    const meKey = JSON.stringify([snap.prs, snap.issues]);
    if (meKey !== this.meKey) {
      this.meKey = meKey;
      await this.o.bus.publish('widget:me', snap.computedAt);
    }
  }

  private async ready(): Promise<Snapshot> {
    if (!this.snapshot) await this.refresh();
    return this.snapshot as Snapshot;
  }

  async get(id: WidgetId, login: string): Promise<WidgetModel> {
    const snap = await this.ready();
    if (id === 'me') return buildMe(login, snap);
    return this.shared.get(id)?.model ?? buildShared(id, snap);
  }

  async prs(): Promise<{ computedAt: string; items: PrView[] }> {
    const snap = await this.ready();
    return { computedAt: snap.computedAt, items: allPrs(snap) };
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

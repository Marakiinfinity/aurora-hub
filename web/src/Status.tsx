// The Hub's own health: a dot at the foot of the sidebar (green, amber, red) and, on a
// click, when GitHub was last read, the webhooks, the quota, the reporters
// and the last Discord and push deliveries.

import { IconActivityHeartbeat, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Since } from './time';
import type { HubStatus } from './types';

const TONE = { ok: 'success', warn: 'amber', down: 'danger' } as const;
const LABEL = { ok: 'Everything works', warn: 'Something needs a look', down: 'The Hub is not syncing' } as const;

export function StatusButton() {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({
    queryKey: ['status'],
    queryFn: async () => {
      const r = await fetch('/api/status');
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as HubStatus;
    },
    refetchInterval: 60_000,
  });
  return (
    <>
      <button
        type="button"
        className="icon-button status-button"
        title={data ? `Hub status: ${LABEL[data.health]}` : 'Hub status'}
        onClick={() => setOpen(true)}
      >
        <IconActivityHeartbeat size={18} />
        {data ? <span className={`status-dot tone-${TONE[data.health]}`} /> : null}
      </button>
      <StatusDialog open={open} onClose={() => setOpen(false)} status={data} />
    </>
  );
}

function StatusDialog({ open, onClose, status: s }: { open: boolean; onClose: () => void; status?: HubStatus }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    const outside = (e: MouseEvent) => {
      if (e.target === d) onClose();
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, [onClose]);
  const when = (at: string | null | undefined) => (at ? <Since at={at} /> : <span className="muted">never</span>);

  return (
    <dialog ref={ref} className="dialog" aria-label="Hub status" onClose={onClose}>
      {open ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2>Hub status</h2>
            <button type="button" className="icon-button" title="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          {!s ? (
            <p className="empty">Loading…</p>
          ) : (
            <div className="setting status">
              <p className={`status-health tone-${TONE[s.health]}`}>
                <span className="dot" /> {LABEL[s.health]}
              </p>
              {s.notes.length ? (
                <ul className="decisions">
                  {s.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              ) : null}

              <h3>GitHub</h3>
              <dl className="facts">
                <dt>Access</dt>
                <dd>{s.access === 'app' ? 'GitHub App' : s.access === 'token' ? 'personal token' : 'none'}</dd>
                <dt>Last read</dt>
                <dd>{when(s.sync.reconcileAt ?? s.sync.backfillAt)} (open PRs, every 10 minutes)</dd>
                <dt>Issues</dt>
                <dd>{when(s.sync.issuesAt)}</dd>
                <dt>TASKS.md</dt>
                <dd>{when(s.sync.tasksAt)}</dd>
                <dt>Quota left</dt>
                <dd>
                  {s.sync.quota ? (
                    <>
                      {s.sync.quota.remaining.toLocaleString()} points (<Since at={s.sync.quota.at} />)
                    </>
                  ) : (
                    <span className="muted">unknown</span>
                  )}
                </dd>
              </dl>

              <h3>Webhooks</h3>
              <dl className="facts">
                <dt>Last one</dt>
                <dd>
                  {s.webhooks.lastAt ? (
                    <>
                      <Since at={s.webhooks.lastAt} /> ({s.webhooks.lastEvent})
                    </>
                  ) : (
                    <span className="muted">none yet: the Hub catches up every 10 minutes</span>
                  )}
                </dd>
                <dt>Last day</dt>
                <dd>
                  {s.webhooks.day.done} handled, {s.webhooks.day.pending} waiting, {s.webhooks.day.failed} failed
                </dd>
              </dl>
              {s.webhooks.failures.length ? (
                <ul className="decisions">
                  {s.webhooks.failures.map((f) => (
                    <li key={`${f.event}-${f.at}`}>
                      {f.event}, <Since at={f.at} />: {f.error ?? 'no error text'}
                    </li>
                  ))}
                </ul>
              ) : null}

              <h3>Deliveries</h3>
              <dl className="facts">
                <dt>Discord</dt>
                <dd>
                  {s.discord?.lastOkAt ? <>last sent {when(s.discord.lastOkAt)}</> : 'nothing sent yet'}
                  {s.discord?.lastErrorAt ? <> · last failure {when(s.discord.lastErrorAt)}</> : null}
                </dd>
                <dt>Push</dt>
                <dd>
                  {s.push.devices} device{s.push.devices === 1 ? '' : 's'}
                  {s.push.lastOkAt ? <> · last sent {when(s.push.lastOkAt)}</> : null}
                  {s.push.lastErrorAt ? (
                    <>
                      {' '}
                      · last failure {when(s.push.lastErrorAt)} ({s.push.lastError})
                    </>
                  ) : null}
                </dd>
              </dl>

              <h3>Reporters ({s.reporters.length})</h3>
              {s.reporters.length ? (
                <ul className="tokens">
                  {s.reporters.map((r) => (
                    <li key={`${r.login}/${r.machine}`}>
                      <span className="token-name">
                        {r.login} · {r.machine}
                      </span>
                      <span className="muted token-used">{reporterVersion(r.version)}</span>
                      <span className="muted token-used">
                        <Since at={r.reportedAt} />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty">Nobody runs one yet.</p>
              )}
              <p className="hint">
                Hub started <Since at={s.startedAt} />.
              </p>
            </div>
          )}
        </div>
      ) : null}
    </dialog>
  );
}

/** The script sends its number ("7"), the desktop app "app-0.1.0". */
function reporterVersion(v: string | null | undefined): string {
  if (!v) return 'v?';
  return /^\d/.test(v) ? `v${v}` : v;
}

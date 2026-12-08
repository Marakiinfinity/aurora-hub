// The Team page (`/plan/team`), the planners' alone: who signs in and how,
// what steers their work, and who sees what, in one place. The team's Focus
// at the top, in the Control room's style; then four tabs, each with its own
// address: People (the roster as a table: roles, areas, access, ways in,
// last seen; a row opens a side panel to edit that person), Who sees what
// (the access table), Ways in (the sign-in teams and logins) and History
// (the access and the priorities' changes, newest first). It took over the
// Access and Priorities pages, whose addresses lead here.

import { IconExternalLink, IconEye, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Role } from '../../src/access/access';
import { AccessSources, AccessTable, ExceptionTags, PersonAccess, ROLE_TITLES, useAccess } from './Access';
import { dutyShort } from './duty';
import { HighlightedList } from './Highlight';
import { FocusCard, PersonAreas, PersonReviews, usePriorities } from './Priorities';
import { follow, personPath, TEAM_TABS, type TeamTab, teamPath, viewAsPath } from './route';
import { Since } from './time';
import { setPageTitle } from './title';
import type { AccessAnswer, AccessPerson, PrioritiesAnswer, SessionUser } from './types';
import { AvatarDot } from './WorkRow';

/** The Team page's address. */
export const TEAM_PATH = teamPath();

const TAB_NAMES: Record<TeamTab, string> = {
  people: 'People',
  access: 'Who sees what',
  sources: 'Ways in',
  history: 'History',
};

/** The Team page: the planners'. Anyone else is told so, without asking the Hub (which refuses them). */
export function TeamPage({ tab }: { tab: TeamTab }) {
  const { data: me } = useQuery<SessionUser & { access: { from: string } | null }>({
    queryKey: ['me'],
    enabled: false,
  });
  useEffect(() => {
    setPageTitle(tab === 'people' ? 'Team' : `Team: ${TAB_NAMES[tab]}`);
    return () => setPageTitle(null);
  }, [tab]);
  const planner = me?.access?.from === 'planner';
  return (
    <main className="page plan team">
      <section className="steering-body" aria-label="Team">
        {!me ? (
          <p className="empty">Loading…</p>
        ) : planner ? (
          <Body tab={tab} />
        ) : (
          <p className="empty">The Team page is for the planners.</p>
        )}
      </section>
    </main>
  );
}

/** One person of the roster, with what both halves of the page know of them. */
interface Member {
  login: string;
  access: AccessPerson | null;
  areas: string[];
  shared: string[];
  /** The epics their areas own (with their titles), and those someone else's have too. */
  epics: { number: number; title: string }[];
  sharedEpics: number[];
  /** Named a reviewer of PRs. */
  reviews: boolean;
  /** A reviewer's duty and this week's count, as the roster says it: "at least 20 · 12 this week". */
  week: string | null;
}

function membersOf(a: AccessAnswer, p: PrioritiesAnswer): Member[] {
  const byLogin = new Map<string, Member>();
  const of = (login: string) => {
    const k = login.toLowerCase();
    const found = byLogin.get(k);
    if (found) return found;
    const m: Member = {
      login,
      access: null,
      areas: [],
      shared: [],
      epics: [],
      sharedEpics: [],
      reviews: false,
      week: null,
    };
    byLogin.set(k, m);
    return m;
  };
  for (const x of a.people) Object.assign(of(x.login), { login: x.login, access: x });
  for (const x of p.people) {
    const m = of(x.login);
    m.areas = x.areas;
    m.shared = x.overlaps.map((o) => o.label.toLowerCase());
    m.epics = (x.epics ?? []).map((n) => ({
      number: n,
      title: p.epics.find((e) => e.number === n)?.title ?? `epic #${n}`,
    }));
    m.sharedEpics = (x.epicOverlaps ?? []).map((o) => o.epic);
  }
  for (const r of p.reviewers ?? []) {
    const m = of(r.login);
    m.reviews = true;
    m.week = r.duty ? `${dutyShort(r.duty)} · ${r.week} this week` : `${r.week} this week`;
  }
  return [...byLogin.values()].sort((x, y) => x.login.localeCompare(y.login, 'en', { sensitivity: 'base' }));
}

function Body({ tab }: { tab: TeamTab }) {
  const a = useAccess();
  const p = usePriorities();
  const [open, setOpen] = useState<string | null>(null);
  const members = useMemo(() => (a.data && p.data ? membersOf(a.data, p.data) : []), [a.data, p.data]);
  // A failed refresh keeps the page as it was: only a first read that fails says so.
  const error = (!a.data && a.error) || (!p.data && p.error);
  if (error) return <p className="empty">{(error as Error).message}</p>;
  if (!a.data || !p.data) return <p className="empty">Loading…</p>;
  const failed = a.failed ?? p.failed;
  const signedIn = members.filter((m) => m.access?.signedIn).length;

  return (
    <>
      <header className="plan-head">
        <div>
          <h2>Team</h2>
          <p className="muted plan-lead">
            {members.length} {members.length === 1 ? 'person' : 'people'} · {signedIn} signed in · {a.data.teams.length}{' '}
            {a.data.teams.length === 1 ? 'team' : 'teams'}
          </p>
        </div>
      </header>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <section className="plan-section team-focus" aria-labelledby="team-focus">
        <header className="plan-section-head">
          <h3 id="team-focus">Focus</h3>
        </header>
        <FocusCard p={p} data={p.data} />
      </section>

      <section className="plan-section team-highlighted" aria-labelledby="team-highlighted">
        <header className="plan-section-head">
          <h3 id="team-highlighted">Highlighted</h3>
        </header>
        <HighlightedList />
      </section>

      <nav className="segmented team-tabs" aria-label="The Team page's tabs">
        {TEAM_TABS.map((t) => (
          <a
            key={t}
            href={teamPath(t)}
            onClick={follow(teamPath(t))}
            className={t === tab ? 'tab-link active' : 'tab-link'}
            aria-current={t === tab ? 'page' : undefined}
          >
            {TAB_NAMES[t]}
          </a>
        ))}
      </nav>

      {tab === 'people' ? (
        <Roster members={members} access={a.data} onOpen={setOpen} />
      ) : tab === 'access' ? (
        <AccessTable a={a} data={a.data} />
      ) : tab === 'sources' ? (
        <AccessSources a={a} data={a.data} />
      ) : (
        <History access={a.data} priorities={p.data} />
      )}

      <PersonPanel
        member={members.find((m) => m.login.toLowerCase() === open?.toLowerCase()) ?? null}
        failed={failed}
        onClose={() => setOpen(null)}
        body={(m) => (
          <>
            <PersonAccess a={a} data={a.data as AccessAnswer} login={m.login} />
            <PersonAreas p={p} data={p.data as PrioritiesAnswer} login={m.login} />
            <PersonReviews p={p} data={p.data as PrioritiesAnswer} login={m.login} />
          </>
        )}
        teams={a.data.teams}
      />
    </>
  );
}

/** How someone gets in, in words: their teams' names, "by login", "owner" (and whether they turned planner off). */
function waysIn(m: Member, teams: AccessAnswer['teams']): string[] {
  return (m.access?.sources ?? []).map((s) =>
    s.kind === 'team'
      ? (teams.find((t) => t.team === s.team.toLowerCase())?.name ?? s.team)
      : s.kind === 'login'
        ? 'by login'
        : s.planner
          ? 'owner'
          : 'owner, planner off',
  );
}

/** Someone's roles as tags, and Reviewer when the planners named them one (not a role: who is suggested PRs to review). */
function RoleTags({ roles, reviewer = false, week }: { roles: string[]; reviewer?: boolean; week?: string | null }) {
  return (
    <span className="rule-tags">
      {roles.map((r) => (
        <span key={r} className={`tag ${r === 'planner' ? 'tone-teal' : 'tone-violet'}`}>
          {ROLE_TITLES[r as Role] ?? r}
        </span>
      ))}
      {reviewer ? (
        <span className="tag tone-teal team-reviewer" title="Reviews PRs">
          Reviewer
        </span>
      ) : null}
      {reviewer && week ? (
        <span
          className="muted team-week"
          title="Their weekly review duty, and the PRs they reviewed since Monday 00:00 UTC"
        >
          {week}
        </span>
      ) : null}
    </span>
  );
}

/** The roster as a table: a row opens that person's side panel. */
function Roster({
  members,
  access,
  onOpen,
}: {
  members: Member[];
  access: AccessAnswer;
  onOpen: (login: string) => void;
}) {
  return (
    <>
      <p className="hint">
        Everyone who may sign in: the sign-in teams' members (read from GitHub every 10 minutes), the people let in by
        their login and the owners in hub.config.yaml, whether or not they have signed in yet. Open a row to give
        someone areas or an exception to their roles.
      </p>
      <div className="plan-table-wrap">
        <table className="plan-table team-table">
          <thead>
            <tr>
              <th className="plan-cell">Person</th>
              <th className="plan-cell">Roles</th>
              <th className="plan-cell">Areas</th>
              <th className="plan-cell">Access</th>
              <th className="plan-cell">Ways in</th>
              <th className="plan-cell">Last seen</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.login}>
                <td className="plan-cell plan-who">
                  <button
                    type="button"
                    className="team-person"
                    aria-label={`Open ${m.login}`}
                    onClick={() => onOpen(m.login)}
                  >
                    <AvatarDot login={m.login} />
                    <span>{m.login}</span>
                  </button>
                </td>
                <td className="plan-cell">
                  {m.access?.roles.length || m.reviews ? (
                    <RoleTags roles={m.access?.roles ?? []} reviewer={m.reviews} week={m.week} />
                  ) : (
                    <span className="muted">none</span>
                  )}
                </td>
                <td className="plan-cell">
                  <span className="rule-tags">
                    {m.areas.map((l) => (
                      <span
                        key={l}
                        className={`tag ${m.shared.includes(l.toLowerCase()) ? 'tone-amber' : 'tone-violet'}`}
                        title={m.shared.includes(l.toLowerCase()) ? 'Someone else has it too' : undefined}
                      >
                        {l}
                        {m.shared.includes(l.toLowerCase()) ? (
                          <span className="visually-hidden">, someone else's too</span>
                        ) : null}
                      </span>
                    ))}
                    {m.epics.map(({ number: n, title }) => (
                      <span
                        key={`epic-${n}`}
                        className={`tag ${m.sharedEpics.includes(n) ? 'tone-amber' : 'tone-violet'}`}
                        title={title + (m.sharedEpics.includes(n) ? ', someone else has it too' : '')}
                      >
                        #{n}
                        {m.sharedEpics.includes(n) ? (
                          <span className="visually-hidden">, someone else's too</span>
                        ) : null}
                      </span>
                    ))}
                  </span>
                </td>
                <td className="plan-cell">
                  {m.access?.planner ? (
                    <span className="muted">everything</span>
                  ) : m.access?.exceptions ? (
                    <ExceptionTags ex={m.access.exceptions} />
                  ) : (
                    <span className="muted">their roles'</span>
                  )}
                </td>
                <td className="plan-cell">
                  <span className="muted">{waysIn(m, access.teams).join(', ') || 'none'}</span>
                </td>
                <td className="plan-cell">
                  {m.access?.lastSignInAt ? (
                    <Since at={m.access.lastSignInAt} />
                  ) : (
                    <span className="muted">not yet</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Someone's side panel: their roles and ways in, their access, their areas. */
function PersonPanel({
  member,
  failed,
  onClose,
  body,
  teams,
}: {
  member: Member | null;
  /** The last change's error: shown here too, as the page behind is out of reach. */
  failed: Error | null;
  onClose: () => void;
  body: (m: Member) => React.ReactNode;
  teams: AccessAnswer['teams'];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (member && !d.open) d.showModal();
    if (!member && d.open) d.close();
  }, [member]);
  useEffect(() => {
    const d = ref.current;
    // A click beside the panel, on its backdrop, closes it.
    const outside = (e: globalThis.MouseEvent) => {
      if (e.target === d) onClose();
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, [onClose]);
  return (
    <dialog ref={ref} className="pr-panel team-panel" aria-label={member ? member.login : 'Person'} onClose={onClose}>
      {member ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2>
              <AvatarDot login={member.login} /> {member.login}
            </h2>
            <a className="button" href={personPath(member.login)} onClick={follow(personPath(member.login))}>
              <IconExternalLink size={16} />
              Their page
            </a>
            <a className="button" href={viewAsPath(member.login)} onClick={follow(viewAsPath(member.login))}>
              <IconEye size={16} />
              View as
            </a>
            <button type="button" className="icon-button" aria-label="Close" title="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          <div className="panel-content">
            {failed ? <p className="hint tone-danger">{failed.message}</p> : null}
            <h3>Roles</h3>
            {member.access?.roles.length ? <RoleTags roles={member.access.roles} /> : <p className="muted">None.</p>}
            <p className="hint">
              {waysIn(member, teams).length
                ? `Through ${waysIn(member, teams).join(', ')}. `
                : 'On no team, login or owners list: they can no longer sign in. '}
              {member.access?.lastSignInAt ? (
                <>
                  Last seen <Since at={member.access.lastSignInAt} />.
                </>
              ) : (
                'Not signed in yet.'
              )}
            </p>
            {body(member)}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

/** The fewest lines either history sends (src/access/store.ts, src/priorities/store.ts): one that sent as many may have more. */
const LOG_LINES = 20;

/**
 * Every change to the team, newest first: who signs in and sees what, what orders the work, and what the Hub
 * wrote on GitHub (docs/writes.md), at whose asking.
 */
function History({ access, priorities }: { access: AccessAnswer; priorities: PrioritiesAnswer }) {
  const writes = access.writes ?? [];
  // Each history comes cut to its latest lines: past the oldest line of one that may hold more, the other's
  // lines would show alone, as if nothing else had changed then.
  const cut = [access.log, priorities.log, writes]
    .filter((log) => log.length >= LOG_LINES)
    .map((log) => log.at(-1)?.at ?? '')
    .sort()
    .at(-1);
  const lines: { at: string; by: string; text: string; about: string; url?: string | null; failed?: boolean }[] = [
    ...access.log.map((l) => ({ ...l, about: 'Access' })),
    ...priorities.log.map((l) => ({ ...l, about: 'Priorities' })),
    ...writes.map((w) => ({ ...w, about: 'GitHub', failed: w.state !== 'done' || w.warn })),
  ]
    .filter((l) => !cut || l.at >= cut)
    .sort((x, y) => y.at.localeCompare(x.at));
  return lines.length ? (
    <ul className="history team-history">
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two identical changes at the same moment are two lines.
        <li key={`${i}-${l.at}`} className="team-line">
          <span className={`tag ${l.failed ? 'tone-warn' : 'tone-muted'}`}>{l.about}</span>{' '}
          {/* The Hub's own (a quiet claim's release): src/github/write-queue.ts HUB. */}
          <b>{l.by === 'aurora-hub' ? 'The Hub' : l.by}</b> {l.text}
          {l.url ? (
            <>
              {' '}
              (
              <a href={l.url} target="_blank" rel="noreferrer">
                open
              </a>
              )
            </>
          ) : null}
          , <Since at={l.at} />
        </li>
      ))}
    </ul>
  ) : (
    <p className="muted">No changes yet.</p>
  );
}

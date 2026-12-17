// The Team page (`/plan/team`), the planners' alone: who is on the team, what
// steers their work, and who sees what, in one place. A lead line with the
// count and a search, then four tabs, each with its own address: People (the
// Highlighted tile, which opens its list; the Priorities, as one grouped
// list: the Team Focus, reviews first, open issues suggested to devs; then
// the roster grouped by highest role, as a guild roster is, a row opening
// that person's sheet), Access (who sees what), Sign-in (the sign-in teams
// and logins) and History (the access and the priorities' changes, newest
// first). It took over the Access and Priorities pages, whose addresses lead
// here.

import { IconChevronRight, IconEye, IconSearch, IconUser, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Role } from '../../src/access/access';
import { AccessSources, AccessTable, PersonAccess, ROLE_TITLES, useAccess } from './Access';
import { DUTY_NAMES } from './duty';
import { HighlightedCard } from './Highlight';
import { CustomRoleTag, useProfiles } from './names';
import { PersonAreas, PersonReviews, PrioritiesList, usePriorities } from './Priorities';
import { CustomRoleField, NicknameField } from './Profile';
import { byRank, grouped, matches, type RosterGroup, wolf } from './roster';
import { follow, navigate, personPath, TEAM_TABS, type TeamTab, teamPath, viewAsPath } from './route';
import { Since } from './time';
import { setPageTitle } from './title';
import type { AccessAnswer, AccessPerson, PrioritiesAnswer, SessionUser } from './types';
import { AvatarDot } from './WorkRow';
import { Pending } from './widgets';

/** The Team page's address. */
export const TEAM_PATH = teamPath();

const TAB_NAMES: Record<TeamTab, string> = {
  people: 'People',
  access: 'Access',
  sources: 'Sign-in',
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
  roles: string[];
  areas: string[];
  shared: string[];
  /** The epics they are assigned (with their titles), and those someone else has too. */
  epics: { number: number; title: string }[];
  sharedEpics: number[];
  /** Named a reviewer of PRs, with their weekly duty and this week's count. */
  reviewer: { duty: PrioritiesAnswer['reviewers'][number]['duty']; week: number } | null;
  /** The reviewers of record this contributor's PRs go to first. */
  recordBy: string[];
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
      roles: [],
      areas: [],
      shared: [],
      epics: [],
      sharedEpics: [],
      reviewer: null,
      recordBy: [],
    };
    byLogin.set(k, m);
    return m;
  };
  for (const x of a.people) Object.assign(of(x.login), { login: x.login, access: x, roles: x.roles });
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
    of(r.login).reviewer = { duty: r.duty, week: r.week };
    for (const c of r.contributors) of(c).recordBy.push(r.login);
  }
  return [...byLogin.values()].sort((x, y) => x.login.localeCompare(y.login, 'en', { sensitivity: 'base' }));
}

function Body({ tab }: { tab: TeamTab }) {
  const a = useAccess();
  const p = usePriorities();
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const { profileOf } = useProfiles();
  const members = useMemo(() => (a.data && p.data ? membersOf(a.data, p.data) : []), [a.data, p.data]);
  // A failed refresh keeps the page as it was: only a first read that fails says so.
  const error = (!a.data && a.error) || (!p.data && p.error);
  if (error || !a.data || !p.data) return <Pending error={error} />;
  const failed = a.failed ?? p.failed;
  const signedIn = members.filter((m) => m.access?.signedIn).length;

  return (
    <>
      <header className="team-hero">
        <div>
          <p className="page-lead team-count">
            {members.length} {members.length === 1 ? 'person' : 'people'} · {signedIn} signed in
          </p>
        </div>
        <label className="team-search">
          <IconSearch size={16} aria-hidden />
          <input
            type="search"
            placeholder="Find a person"
            aria-label="Find a person"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              // The roster is what a search looks through: it shows it.
              if (tab !== 'people' && e.target.value) navigate(teamPath('people'));
            }}
          />
        </label>
      </header>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <nav className="segmented quiet team-tabs" aria-label="The Team page's tabs">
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
        <>
          <section className="team-band" aria-label="At a glance">
            <HighlightedCard me={p.data.login} />
          </section>
          <section className="team-section" aria-labelledby="team-priorities">
            <h2 id="team-priorities">Priorities</h2>
            <PrioritiesList p={p} data={p.data} />
          </section>
          <Roster
            members={members.filter((m) => matches(m.login, query, profileOf(m.login)?.nickname))}
            access={a.data}
            onOpen={setOpen}
          />
        </>
      ) : tab === 'access' ? (
        <AccessTable a={a} data={a.data} />
      ) : tab === 'sources' ? (
        <AccessSources a={a} data={a.data} />
      ) : (
        <History access={a.data} priorities={p.data} />
      )}

      <PersonSheet
        member={members.find((m) => m.login.toLowerCase() === open?.toLowerCase()) ?? null}
        failed={failed}
        onClose={() => setOpen(null)}
        body={(m) => (
          <>
            <NicknameField login={m.login} sheet />
            <PersonAccess a={a} data={a.data as AccessAnswer} login={m.login} />
            <PersonAreas p={p} data={p.data as PrioritiesAnswer} login={m.login} />
            <PersonReviews p={p} data={p.data as PrioritiesAnswer} login={m.login} />
            <CustomRoleField login={m.login} />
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

/** How someone gets in, after when they were last seen: "via the Devs team", "by their login", "as an owner". */
function viaWords(m: Member, teams: AccessAnswer['teams']): string | null {
  const ways = (m.access?.sources ?? []).map((s) =>
    s.kind === 'team'
      ? `via the ${teams.find((t) => t.team === s.team.toLowerCase())?.name ?? s.team} team`
      : s.kind === 'login'
        ? 'by their login'
        : s.planner
          ? 'as an owner'
          : 'as an owner, planner off',
  );
  return ways.length ? ways.join(', ') : null;
}

/** The Aurora wolf, next to the name of devs and above. */
function Wolf({ size }: { size: number }) {
  return (
    <img
      className="team-wolf"
      src="/icons/aurora-wolf.svg"
      alt="Aurora team"
      title="Aurora team"
      width={size}
      height={size}
    />
  );
}

/**
 * Someone's custom role, their roles as tags, and Reviewer when the planners
 * named them one (not a role: who is suggested PRs to review).
 */
function RoleTags({ login, roles, reviewer = false }: { login: string; roles: string[]; reviewer?: boolean }) {
  const custom = useProfiles().profileOf(login)?.customRole;
  return (
    <span className="rule-tags">
      {custom ? <CustomRoleTag role={custom} /> : null}
      {byRank(roles).map((r) => (
        // A role is a fact, not a state: no colour (teal is QA and builds', violet choices').
        <span key={r} className="tag tone-muted">
          {ROLE_TITLES[r as Role] ?? r}
        </span>
      ))}
      {reviewer ? (
        <span className="tag tone-muted team-reviewer" title="Reviews PRs">
          Reviewer
        </span>
      ) : null}
    </span>
  );
}

/**
 * What a row says under the name: their login when a nickname shows instead,
 * how they get in, then only what differs from their roles.
 */
function statusLine(m: Member, teams: AccessAnswer['teams'], nicknamed: boolean, nameOf: (l: string) => string) {
  const access = m.access?.planner ? 'Full access' : m.access?.exceptions ? 'Custom access' : null;
  const record = m.recordBy.length ? `Reviewer: ${m.recordBy.map(nameOf).join(', ')}` : null;
  return [nicknamed ? `@${m.login}` : null, waysIn(m, teams).join(', ') || 'No way in', access, record]
    .filter(Boolean)
    .join(' · ');
}

/** A reviewer's week in the roster: the duty's name, the count, and a meter against a Goal or a Limit. */
function WeekCell({ reviewer }: { reviewer: Member['reviewer'] }) {
  // Someone who doesn't review has no week: an empty cell, the columns kept.
  if (!reviewer) return <span />;
  const { duty, week } = reviewer;
  const goal = duty && 'count' in duty ? duty.count : null;
  return (
    <span className="team-week" title="Their weekly reviews, since Monday 00:00 UTC">
      <span className="team-week-line">
        <span className="muted">{duty ? DUTY_NAMES[duty.kind] : 'No duty'}</span>{' '}
        <b>{goal !== null ? `${week} of ${goal}` : week}</b>
      </span>
      <span className="meter">
        <span
          // A Limit reached is a state (no more suggested to them): amber, not the gradient's good news.
          className={duty?.kind === 'upTo' && goal !== null && week >= goal ? 'full' : ''}
          style={{ width: `${goal !== null ? Math.min(100, Math.round((week / goal) * 100)) : week ? 100 : 0}%` }}
        />
      </span>
    </span>
  );
}

/** The roster: filter chips by group, then each group with its count; a row opens that person's sheet. */
function Roster({
  members,
  access,
  onOpen,
}: {
  members: Member[];
  access: AccessAnswer;
  onOpen: (login: string) => void;
}) {
  const [only, setOnly] = useState<RosterGroup | 'all'>('all');
  const { nameOf, profileOf } = useProfiles();
  // Each group in the order of the names it shows.
  const groups = grouped(
    [...members].sort((x, y) => nameOf(x.login).localeCompare(nameOf(y.login), 'en', { sensitivity: 'base' })),
  );
  const shown = groups.filter((g) => only === 'all' || g.key === only);
  return (
    <>
      <fieldset className="chips team-chips">
        <legend className="visually-hidden">Show</legend>
        {[
          { key: 'all' as const, name: 'All', count: members.length },
          ...groups.map((g) => ({ key: g.key, name: g.name, count: g.people.length })),
        ].map((c) => (
          <button
            key={c.key}
            type="button"
            className="chip"
            aria-pressed={only === c.key}
            onClick={() => setOnly(c.key)}
          >
            {c.name}
            <span className="chip-count">
              <span className="visually-hidden">, </span>
              {c.count}
            </span>
          </button>
        ))}
      </fieldset>
      {shown.length ? null : <p className="empty">Nobody matches.</p>}
      {shown.map((g) => (
        <section key={g.key} className="team-group" aria-labelledby={`team-group-${g.key}`}>
          <h3 id={`team-group-${g.key}`}>
            {g.name} <span className="muted">{g.people.length}</span>
          </h3>
          <ul className="card team-roster" aria-label={g.name}>
            {g.people.map((m) => (
              <li key={m.login} className="team-roster-item">
                {/* Named by what it shows (name, roles, how they get in, last seen): a screen reader hears the row. */}
                <button type="button" className="team-row" title={`@${m.login}`} onClick={() => onOpen(m.login)}>
                  <AvatarDot login={m.login} />
                  <span className="team-row-who">
                    <span className="team-row-name">
                      <span className="team-name">{nameOf(m.login)}</span>
                      {wolf(m.roles) ? <Wolf size={18} /> : null}
                      <RoleTags login={m.login} roles={m.roles} reviewer={!!m.reviewer} />
                      {m.areas.length || m.epics.length ? (
                        <>
                          <span className="team-dot" aria-hidden>
                            ·
                          </span>
                          <span className="team-row-areas rule-tags">
                            {m.areas.map((l) => (
                              <span
                                key={l}
                                className={`tag ${m.shared.includes(l.toLowerCase()) ? 'tone-amber' : 'tone-muted'}`}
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
                                className={`tag ${m.sharedEpics.includes(n) ? 'tone-amber' : 'tone-muted'}`}
                                title={title + (m.sharedEpics.includes(n) ? ', someone else has it too' : '')}
                              >
                                #{n}
                                {m.sharedEpics.includes(n) ? (
                                  <span className="visually-hidden">, someone else's too</span>
                                ) : null}
                              </span>
                            ))}
                          </span>
                        </>
                      ) : null}
                    </span>
                    <span className="team-row-line">
                      {statusLine(m, access.teams, !!profileOf(m.login)?.nickname, nameOf)}
                    </span>
                  </span>
                  <WeekCell reviewer={m.reviewer} />
                  <span className="team-row-seen muted">
                    {m.access?.lastSignInAt ? (
                      <>
                        Signed in <Since at={m.access.lastSignInAt} />
                      </>
                    ) : (
                      'Never signed in'
                    )}
                  </span>
                  <IconChevronRight size={16} className="muted" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** Someone's sheet: who they are and how they get in, then their access, assigned labels and epics, and reviews. */
function PersonSheet({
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
  const { nameOf, profileOf } = useProfiles();
  const ref = useRef<HTMLDialogElement>(null);
  const via = member ? viaWords(member, teams) : null;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (member && !d.open) d.showModal();
    if (!member && d.open) d.close();
  }, [member]);
  useEffect(() => {
    const d = ref.current;
    // A click beside the sheet, on its backdrop, closes it.
    const outside = (e: globalThis.MouseEvent) => {
      if (e.target === d) onClose();
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, [onClose]);
  return (
    <dialog
      ref={ref}
      className="pr-panel team-panel"
      aria-label={member ? nameOf(member.login) : 'Person'}
      onClose={onClose}
      // Escape: its state follows at once, even where a browser leaves out the close event after the cancel.
      onCancel={onClose}
    >
      {member ? (
        <div className="dialog-body">
          <header className="sheet-head">
            <div className="sheet-who">
              <AvatarDot login={member.login} />
              <div>
                <h2>
                  {nameOf(member.login)}
                  {wolf(member.roles) ? <Wolf size={24} /> : null}
                </h2>
                {member.roles.length || member.reviewer || profileOf(member.login)?.customRole ? (
                  <RoleTags login={member.login} roles={member.roles} reviewer={!!member.reviewer} />
                ) : (
                  <span className="muted">No role</span>
                )}
                <p className="muted sheet-seen">
                  {profileOf(member.login)?.nickname ? `@${member.login} · ` : null}
                  {member.access?.lastSignInAt ? (
                    <>
                      Last seen <Since at={member.access.lastSignInAt} />
                    </>
                  ) : (
                    'Never signed in'
                  )}
                  {via
                    ? member.access?.lastSignInAt
                      ? ` ${via}`
                      : ` · may sign in ${via}`
                    : ' · On no team, login or owners list: they can no longer sign in'}
                </p>
              </div>
              <button type="button" className="icon-button" aria-label="Close" title="Close" onClick={onClose}>
                <IconX size={18} />
              </button>
            </div>
            <div className="sheet-actions">
              <a className="button" href={personPath(member.login)} onClick={follow(personPath(member.login))}>
                <IconUser size={16} />
                Profile
              </a>
              <a className="button" href={viewAsPath(member.login)} onClick={follow(viewAsPath(member.login))}>
                <IconEye size={16} />
                View as
              </a>
            </div>
          </header>
          <div className="panel-content sheet-content">
            {failed ? <p className="hint tone-danger">{failed.message}</p> : null}
            {body(member)}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * A history line's words, its link named by what it opens: "#937 on GitHub" in the words becomes the link,
 * else the link is added after them.
 */
function LineText({ text, url }: { text: string; url?: string | null }) {
  if (!url) return <>{text}</>;
  const named = /#\d+ on GitHub/.exec(text);
  const link = (words: string) => (
    <a href={url} target="_blank" rel="noreferrer">
      {words}
    </a>
  );
  if (named)
    return (
      <>
        {text.slice(0, named.index)}
        {link(named[0])}
        {text.slice(named.index + named[0].length)}
      </>
    );
  const n = /\/(\d+)(?:[/?#]|$)/.exec(url)?.[1];
  return (
    <>
      {text} ({link(n ? `#${n} on GitHub` : 'on GitHub')})
    </>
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
          {/* The Hub's own: a quiet claim's release (src/github/write-queue.ts HUB), a sign-in team's change (src/auth/sign-in-teams.ts). */}
          <b>{l.by === 'aurora-hub' || l.by === 'hub' ? 'The Hub' : l.by}</b> <LineText text={l.text} url={l.url} />,{' '}
          <Since at={l.at} />
        </li>
      ))}
    </ul>
  ) : (
    <p className="muted">No changes yet.</p>
  );
}

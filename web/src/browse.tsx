// Board and Tasks: pick a list, search it, in their filter bar
// (FilterBar.tsx) and in the address (`?list=`, `?who=`, `?state=`,
// `?section=`, `?q=`; the last choice in this browser while it has none).
// The Hub does the filtering (/api/board, /api/tasks); a push of the board
// or tasks widget means something changed, and the open list is asked again.

import { IconLayoutKanban, IconListCheck } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { FilterBar, FilterEmpty } from './FilterBar';
import { useStars } from './Highlight';
import { usePlanner } from './HighlightBar';
import { closedOf } from './progress';
import { setParams, signIn, useParam, useSearchString, VIEW_APPLIED } from './route';
import type { BoardAnswer, BoardItem, TaskState, TasksAnswer } from './types';
import { type ReasonTone, Tag, WorkRow } from './WorkRow';
import { Card, InlineCode, loading, Pending, useWidget } from './widgets';

/** A choice kept in this browser between visits. */
function useStored<T extends string>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T | null) ?? initial;
    } catch {
      return initial;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      // storage blocked: kept until the page closes
    }
  };
  return [value, set];
}

/** The search box's text, and the search in the address (`?q=`), set 250 ms after the last key. */
function useSearch(): [string, string, (v: string) => void] {
  const inUrl = useParam('q');
  const [text, setText] = useState(inUrl);
  // The search changed elsewhere (Back, a link): the box follows, not while typing.
  useEffect(() => {
    setText((t) => (t.trim() === inUrl ? t : inUrl));
  }, [inUrl]);
  // A saved view: what was being typed and not applied yet goes, rather than land on top of it.
  useEffect(() => {
    const reset = () => setText(new URLSearchParams(location.search).get('q') ?? '');
    addEventListener(VIEW_APPLIED, reset);
    return () => removeEventListener(VIEW_APPLIED, reset);
  }, []);
  useEffect(() => {
    if (text.trim() === inUrl) return;
    const t = setTimeout(() => setParams({ q: text.trim() || null }), 250);
    return () => clearTimeout(t);
  }, [text, inUrl]);
  return [text, inUrl, setText];
}

/**
 * A choice in the address (`?name=`). An address of its own (a link, a saved
 * view) means the default where it says nothing; a bare page opens on the
 * last choice made in this browser, written into the address so that what
 * shows is what a link or a saved view gives back.
 */
function useChoice<T extends string>(name: string, key: string, initial: T): [T, (v: T) => void] {
  const [stored, store] = useStored<T>(key, initial);
  const search = useSearchString();
  // Whether the page opened bare: read once, before any choice writes itself in.
  const [bare] = useState(() => !location.search);
  const param = new URLSearchParams(search).get(name);
  // Until the choices are written in, a bare page shows the stored ones; an address that says
  // something else and not this one means the default.
  const value = (param || (bare && !search ? stored : initial)) as T;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on a bare page.
  useEffect(() => {
    if (bare && stored !== initial) setParams({ [name]: stored });
  }, []);
  return [
    value,
    (v: T) => {
      store(v);
      setParams({ [name]: v === initial ? null : v });
    },
  ];
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (r.status === 401 || r.status === 403) signIn();
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

export function Board() {
  // The per-user board widget changes when an issue does: the list follows it.
  const { data: widget } = useWidget<{ computedAt: string }>('board');
  const [list, setList] = useChoice<string>('list', 'hub-board-list', 'Triage');
  const [mine, setMine] = useChoice<'all' | 'mine'>('who', 'hub-board-mine', 'all');
  const [text, q, setText] = useSearch();
  const planner = usePlanner();
  const { data, isFetching, error } = useQuery({
    queryKey: ['board', list, mine, q, widget?.computedAt],
    queryFn: () =>
      getJson<BoardAnswer>(
        `/api/board?list=${encodeURIComponent(list)}&mine=${mine === 'mine' ? 1 : 0}&q=${encodeURIComponent(q)}`,
      ),
    placeholderData: keepPreviousData,
  });
  // A list or a whose the address names wrong (an old link, a typo): the default, said plainly.
  useEffect(() => {
    if (data && !data.lists.some((l) => l.key === list)) setParams({ list: null });
    if (mine !== 'all' && mine !== 'mine') setParams({ who: null });
  }, [data, list, mine]);

  return (
    <Card title="Board" icon={<IconLayoutKanban size={18} />} tone="muted" count={data?.total}>
      {data ? <BoardLead lists={data.lists} /> : null}
      <FilterBar
        label="Filter the board"
        text={text}
        onText={setText}
        placeholder="Search issues…"
        help={
          <>
            Words match titles and labels; a <code>#number</code> finds that issue; a login, its person's.
          </>
        }
        results={data ? `${data.items.length} issue${data.items.length === 1 ? '' : 's'}` : undefined}
        views={data?.lists.map((l) => ({ id: l.key, label: l.label, count: l.count })) ?? []}
        viewsLabel="Board list"
        view={list}
        onView={setList}
      >
        <fieldset className="segmented small" aria-label="Whose issues">
          {(['all', 'mine'] as const).map((v) => (
            <label key={v} className={mine === v ? 'active' : ''}>
              <input type="radio" name="board-mine" value={v} checked={mine === v} onChange={() => setMine(v)} />
              {v === 'all' ? 'Everyone' : 'Mine'}
            </label>
          ))}
        </fieldset>
      </FilterBar>
      {/* A refetch that failed keeps the last list on screen: say so above it, or it reads as the answer. */}
      {error ? (
        data ? (
          <p className="hint">
            <Pending error={error} compact />
          </p>
        ) : (
          <Pending error={error} />
        )
      ) : null}
      {!data ? (
        error ? null : (
          loading
        )
      ) : (
        <>
          {data.items.length ? (
            <ul className={`rows board-items${isFetching ? ' fetching' : ''}`}>
              {data.items.map((i) => (
                <BoardRow key={i.number} item={i} triage={list === 'Triage'} planner={!!planner} />
              ))}
            </ul>
          ) : q ? (
            <FilterEmpty text={text} onClear={() => setText('')} />
          ) : (
            <p className="empty">No issue in {data.lists.find((l) => l.key === list)?.label ?? list}.</p>
          )}
          {data.total > data.items.length ? (
            <p className="footnote">
              The first {data.items.length} of {data.total}: search to narrow it.
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}

/** The Board's lead: how many are open and how many wait for the triage, from its lists' counts. */
function BoardLead({ lists }: { lists: BoardAnswer['lists'] }) {
  const open = lists.find((l) => l.key === 'all')?.count;
  const triage = lists.find((l) => l.key === 'Triage')?.count;
  if (open == null) return null;
  return (
    <p className="page-lead">
      {open} open{triage ? ` · ${triage} to triage` : ''}
    </p>
  );
}

function BoardRow({ item: i, triage, planner }: { item: BoardItem; triage: boolean; planner: boolean }) {
  const starOf = useStars();
  const tags: ReactNode[] = [];
  if (i.priority)
    tags.push(
      <Tag key="p" tone={i.priority === 'Urgent' ? 'danger' : 'muted'} title="Board Priority">
        {i.priority}
      </Tag>,
    );
  if (i.type && i.type !== 'Epic') tags.push(<Tag key="t">{i.type}</Tag>);
  const detail = [
    i.type === 'Epic' && i.status ? i.status : null,
    i.assignees.length > 1 ? i.assignees.join(', ') : null,
    i.pr ? `PR #${i.pr.number}` : null,
  ].filter(Boolean);
  return (
    <WorkRow
      kind="issue"
      title={i.title}
      number={i.number}
      url={i.url}
      // Urgent is broken until someone is on it.
      rail={i.priority === 'Urgent' ? 'danger' : triage && planner ? 'warn' : null}
      // In Triage, what to do: a planner's to triage, waiting on one for anyone else.
      reason={triage ? (planner ? { text: 'Triage it', tone: 'warn' } : { text: 'Waiting for the triage' }) : null}
      detail={
        i.sub ? (
          <span className="epic-progress" title={`${i.sub.done} of ${i.sub.total} sub-issues closed`}>
            <span className="meter">
              <span style={{ width: `${Math.round((100 * i.sub.done) / i.sub.total)}%` }} />
            </span>
            {closedOf(i.sub.done, i.sub.total)}
            {detail.length ? ` · ${detail.join(' · ')}` : ''}
          </span>
        ) : (
          detail.join(' · ') || null
        )
      }
      tags={tags}
      person={i.assignees[0] ?? null}
      since={triage ? i.createdAt : i.updatedAt}
      sinceTitle={triage ? 'Opened' : 'Last updated'}
      // An epic orders nothing itself: no star, its place kept so the ages line up.
      end={i.type === 'Epic' ? <span className="end-slot" aria-hidden /> : starOf(i.number, i.title)}
      // Urgent is the highest Priority: on the Board every Urgent issue pulses.
      urgent={i.priority === 'Urgent'}
      moving={i.priority === 'Urgent'}
    />
  );
}

// The tasks' states, from their column in It's a Plan; named, as TASKS.md's markers were.
const STATES: { key: string; label: string; title: string }[] = [
  { key: 'open', label: 'Open', title: 'To do, in progress and grid check' },
  { key: 'todo', label: 'To do', title: 'Backlog and Todo' },
  { key: 'inProgress', label: 'In progress', title: 'In progress' },
  { key: 'gridCheck', label: 'Grid check', title: 'Done, to verify on the grid' },
  { key: 'done', label: 'Done', title: 'Done' },
  { key: 'canceled', label: 'Canceled', title: 'Canceled' },
  { key: 'all', label: 'All', title: 'Every task' },
];
const STATE_TONE: Record<TaskState, ReasonTone> = {
  todo: 'muted',
  inProgress: 'amber',
  gridCheck: 'violet',
  done: 'success',
  canceled: 'muted',
};
const stateLabel = (st: TaskState) => STATES.find((x) => x.key === st)?.label ?? st;

export function Tasks() {
  const { data: widget } = useWidget<{ tasks: { fetchedAt: string | null } | null }>('tasks');
  const [state, setState] = useChoice<string>('state', 'hub-tasks-state', 'open');
  const [section, setSection] = useChoice<string>('section', 'hub-tasks-section', 'Priority');
  const [text, q, setText] = useSearch();
  const { data, isFetching, error } = useQuery({
    queryKey: ['tasks', state, section, q, widget?.tasks?.fetchedAt],
    queryFn: () =>
      getJson<TasksAnswer>(
        `/api/tasks?state=${encodeURIComponent(state)}&section=${encodeURIComponent(section === 'all' ? '' : section)}&q=${encodeURIComponent(q)}`,
      ),
    placeholderData: keepPreviousData,
  });
  // A state or a section the address names wrong: the default.
  useEffect(() => {
    if (!STATES.some((m) => m.key === state)) setParams({ state: null });
    if (data?.sections.length && section && section !== 'all' && !data.sections.some((x) => x.name === section))
      setParams({ section: null });
  }, [data, state, section]);
  const counts = data?.states;
  const count = (key: string) =>
    !counts
      ? 0
      : key === 'open'
        ? counts.todo + counts.inProgress + counts.gridCheck
        : key === 'all'
          ? Object.values(counts).reduce((a, b) => a + b, 0)
          : (counts[key as TaskState] ?? 0);

  return (
    <Card title="Tasks" icon={<IconListCheck size={18} />} tone="muted" count={data?.total}>
      {counts ? (
        <p className="page-lead">
          {count('open')} open task{count('open') === 1 ? '' : 's'}
          {section && section !== 'all' ? ` in ${section}` : ''}
          {data?.source ? (
            <>
              {' '}
              in{' '}
              <a href={data.source.url} target="_blank" rel="noreferrer">
                {data.source.project}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      <FilterBar
        label="Filter the tasks"
        text={text}
        onText={setText}
        placeholder="Search the tasks"
        results={data ? `${data.items.length} task${data.items.length === 1 ? '' : 's'}` : undefined}
        views={data ? STATES.map((m) => ({ id: m.key, label: m.label, title: m.title, count: count(m.key) })) : []}
        viewsLabel="Task state"
        view={state}
        onView={setState}
      >
        <select aria-label="Section" value={section} onChange={(e) => setSection(e.target.value)}>
          <option value="all">All sections</option>
          {data?.sections.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name} ({s.open} open)
            </option>
          ))}
        </select>
      </FilterBar>
      {/* A refetch that failed keeps the last list on screen: say so above it, or it reads as the answer. */}
      {error ? (
        data ? (
          <p className="hint">
            <Pending error={error} compact />
          </p>
        ) : (
          <Pending error={error} />
        )
      ) : null}
      {!data ? (
        error ? null : (
          loading
        )
      ) : !data.source ? (
        <p className="empty">
          The Hub reads no It's a Plan project: it needs the plan block of hub.config.yaml and its key (PLAN_API_KEY).
        </p>
      ) : data.sections.length === 0 ? (
        <p className="empty">The tasks aren't read yet.</p>
      ) : (
        <>
          {data.items.length ? (
            <ul className={`task-lines${isFetching ? ' fetching' : ''}`}>
              {data.items.map((t) => (
                <li key={t.identifier} className="task-line">
                  <Tag tone={STATE_TONE[t.state]} title={t.column}>
                    {stateLabel(t.state)}
                  </Tag>
                  <span className="task-text" title={t.title}>
                    <a href={t.url} target="_blank" rel="noreferrer">
                      {t.identifier}
                    </a>{' '}
                    {t.depth > 0 ? <span className="muted">↳ </span> : null}
                    <InlineCode text={t.title} />
                  </span>
                  {t.priority === 'urgent' || t.priority === 'high' ? (
                    <Tag tone={t.priority === 'urgent' ? 'danger' : 'muted'} title="Priority in It's a Plan">
                      {t.priority === 'urgent' ? 'Urgent' : 'High'}
                    </Tag>
                  ) : null}
                  {section && section !== 'all' ? null : <span className="ago">{t.section}</span>}
                </li>
              ))}
            </ul>
          ) : q ? (
            <FilterEmpty text={text} onClear={() => setText('')} />
          ) : (
            <p className="empty">No task here.</p>
          )}
          {data.total > data.items.length ? (
            <p className="footnote">
              The first {data.items.length} of {data.total}: search to narrow it.
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}

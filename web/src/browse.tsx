// Board and Tasks: pick a list, search it, in their filter bar
// (FilterBar.tsx) and in the address (`?list=`, `?who=`, `?state=`,
// `?section=`, `?q=`; the last choice in this browser while it has none).
// The Hub does the filtering (/api/board, /api/tasks); a push of the board
// or tasks widget means something changed, and the open list is asked again.

import { IconLayoutKanbanFilled, IconListCheck } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { FilterBar } from './FilterBar';
import { setParams, signIn, useParam } from './route';
import type { BoardAnswer, BoardItem, TaskMarker, TasksAnswer } from './types';
import { Tag, WorkRow } from './WorkRow';
import { Card, InlineCode, loading, useWidget } from './widgets';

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
  // Changed elsewhere (Back, a saved view): the box follows, not while typing.
  useEffect(() => {
    setText((t) => (t.trim() === inUrl ? t : inUrl));
  }, [inUrl]);
  useEffect(() => {
    if (text.trim() === inUrl) return;
    const t = setTimeout(() => setParams({ q: text.trim() || null }), 250);
    return () => clearTimeout(t);
  }, [text, inUrl]);
  return [text, inUrl, setText];
}

/** A choice in the address (`?name=`), the last one made in this browser while it has none. */
function useChoice<T extends string>(name: string, key: string, initial: T): [T, (v: T) => void] {
  const [stored, store] = useStored<T>(key, initial);
  const value = (useParam(name) || stored) as T;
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
  const { data, isFetching, error } = useQuery({
    queryKey: ['board', list, mine, q, widget?.computedAt],
    queryFn: () =>
      getJson<BoardAnswer>(
        `/api/board?list=${encodeURIComponent(list)}&mine=${mine === 'mine' ? 1 : 0}&q=${encodeURIComponent(q)}`,
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <Card title="Board" icon={<IconLayoutKanbanFilled size={18} />} tone="violet" count={data?.total}>
      <FilterBar
        label="Filter the board"
        text={text}
        onText={setText}
        placeholder="Search issues, #number, label, person"
        views={data?.lists.map((l) => ({ id: l.key, label: l.label, count: l.count })) ?? []}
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
      {error ? <p className="empty tone-danger">Could not load the board.</p> : null}
      {!data ? (
        loading
      ) : (
        <>
          {data.items.length ? (
            <ul className={`rows board-items${isFetching ? ' fetching' : ''}`}>
              {data.items.map((i) => (
                <BoardRow key={i.number} item={i} triage={list === 'Triage'} />
              ))}
            </ul>
          ) : (
            <p className="empty">{q ? 'Nothing matches.' : 'Nothing in this list.'}</p>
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

function BoardRow({ item: i, triage }: { item: BoardItem; triage: boolean }) {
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
      rail={i.priority === 'Urgent' ? 'danger' : null}
      detail={
        i.sub ? (
          <span className="epic-progress" title={`${i.sub.done} of ${i.sub.total} sub-issues closed`}>
            <span className="meter">
              <span style={{ width: `${Math.round((100 * i.sub.done) / i.sub.total)}%` }} />
            </span>
            {i.sub.done}/{i.sub.total}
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
    />
  );
}

const MARKERS: { key: string; label: string; title: string }[] = [
  { key: 'open', label: 'Open', title: 'To do, in progress and to verify' },
  { key: '⬜', label: '⬜', title: 'To do' },
  { key: '🔧', label: '🔧', title: 'In progress' },
  { key: '🟡', label: '🟡', title: 'Done, to verify on the grid' },
  { key: '✅', label: '✅', title: 'Done' },
  { key: 'all', label: 'All', title: 'Every task line' },
];

export function Tasks() {
  const { data: widget } = useWidget<{ tasks: { fetchedAt: string | null } | null }>('tasks');
  const [marker, setMarker] = useChoice<string>('state', 'hub-tasks-marker', 'open');
  const [section, setSection] = useChoice<string>('section', 'hub-tasks-section', 'Priority');
  const [text, q, setText] = useSearch();
  const { data, isFetching, error } = useQuery({
    queryKey: ['tasks', marker, section, q, widget?.tasks?.fetchedAt],
    queryFn: () =>
      getJson<TasksAnswer>(
        `/api/tasks?marker=${encodeURIComponent(marker)}&section=${encodeURIComponent(section === 'all' ? '' : section)}&q=${encodeURIComponent(q)}`,
      ),
    placeholderData: keepPreviousData,
  });
  const counts = data?.markers;
  const count = (key: string) =>
    !counts
      ? 0
      : key === 'open'
        ? counts['⬜'] + counts['🔧'] + counts['🟡']
        : key === 'all'
          ? counts['⬜'] + counts['🔧'] + counts['🟡'] + counts['✅']
          : counts[key as TaskMarker];

  return (
    <Card title="Tasks" icon={<IconListCheck size={18} />} tone="violet" count={data?.total}>
      <FilterBar
        label="Filter the tasks"
        text={text}
        onText={setText}
        placeholder="Search TASKS.md"
        views={MARKERS.map((m) => ({ id: m.key, label: m.label, title: m.title, count: count(m.key) }))}
        view={marker}
        onView={setMarker}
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
      {error ? <p className="empty tone-danger">Could not load the tasks.</p> : null}
      {!data ? (
        loading
      ) : data.sections.length === 0 ? (
        <p className="empty">TASKS.md isn't read yet.</p>
      ) : (
        <>
          {data.items.length ? (
            <ul className={`task-lines${isFetching ? ' fetching' : ''}`}>
              {data.items.map((t) => (
                <li
                  key={t.line}
                  className="task-line"
                  style={{ paddingLeft: `calc(var(--sp-4) * ${1 + Math.min(t.depth, 4)})` }}
                >
                  <span className="marker">{t.marker}</span>
                  <span className="task-text" title={t.text}>
                    <InlineCode text={t.text} />
                  </span>
                  <a className="ago" href={`${data.fileUrl}#L${t.line}`} target="_blank" rel="noreferrer">
                    {section && section !== 'all' ? `L${t.line}` : t.section}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">{q ? 'Nothing matches.' : 'No task here.'}</p>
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

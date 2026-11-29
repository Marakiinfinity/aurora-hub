// Board and Tasks: pick a list, search it. The Hub does the filtering
// (/api/board, /api/tasks); a push of the board or tasks widget means
// something changed, and the open list is asked again.

import { IconLayoutKanbanFilled, IconListCheck, IconSearch } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { signIn } from './route';
import { Ago } from './time';
import type { BoardAnswer, BoardItem, TaskMarker, TasksAnswer } from './types';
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

/** The search box's text, and the same text 250 ms after the last key. */
function useSearch(): [string, string, (v: string) => void] {
  const [text, setText] = useState('');
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSettled(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  return [text, settled, setText];
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (r.status === 401 || r.status === 403) signIn();
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="search">
      <IconSearch size={15} />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

const priorityTone: Record<string, string> = { Urgent: 'danger', High: 'warn', Medium: 'amber', Low: 'muted' };
const typeTone: Record<string, string> = { Bug: 'danger', Feature: 'teal', Task: 'muted', Epic: 'violet' };

export function Board() {
  // The per-user board widget changes when an issue does: the list follows it.
  const { data: widget } = useWidget<{ computedAt: string }>('board');
  const [list, setList] = useStored<string>('hub-board-list', 'Triage');
  const [mine, setMine] = useStored<'all' | 'mine'>('hub-board-mine', 'all');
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
      <div className="browse-bar">
        <SearchBox value={text} onChange={setText} placeholder="Search issues, #number, label, person" />
        <fieldset className="segmented small" aria-label="Whose issues">
          {(['all', 'mine'] as const).map((v) => (
            <label key={v} className={mine === v ? 'active' : ''}>
              <input type="radio" name="board-mine" value={v} checked={mine === v} onChange={() => setMine(v)} />
              {v === 'all' ? 'Everyone' : 'Mine'}
            </label>
          ))}
        </fieldset>
      </div>
      {error ? <p className="empty tone-danger">Could not load the board.</p> : null}
      {!data ? (
        loading
      ) : (
        <>
          <div className="chips" role="tablist" aria-label="Board list">
            {data.lists.map((l) => (
              <button
                key={l.key}
                type="button"
                role="tab"
                aria-selected={list === l.key}
                className={`chip${list === l.key ? ' active' : ''}${l.count ? '' : ' none'}`}
                onClick={() => setList(l.key)}
              >
                {l.label} <b>{l.count}</b>
              </button>
            ))}
          </div>
          {data.items.length ? (
            <ul className={`issues board-items${isFetching ? ' fetching' : ''}`}>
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
  return (
    <li className="board-item">
      <div className="pr-head">
        <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
          #{i.number}
        </a>
        <a className="issue-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
          {i.title}
        </a>
        <span className="ago" title={triage ? 'Opened' : 'Last updated'}>
          <Ago at={triage ? i.createdAt : i.updatedAt} />
        </span>
      </div>
      <div className="pr-meta">
        {i.type ? <span className={`tag tone-${typeTone[i.type] ?? 'muted'}`}>{i.type}</span> : null}
        {i.priority ? <span className={`tag tone-${priorityTone[i.priority] ?? 'muted'}`}>{i.priority}</span> : null}
        {i.sub ? (
          <span className="epic-progress" title={`${i.sub.done} of ${i.sub.total} sub-issues closed`}>
            <span className="meter">
              <span style={{ width: `${Math.round((100 * i.sub.done) / i.sub.total)}%` }} />
            </span>
            {i.sub.done}/{i.sub.total}
          </span>
        ) : null}
        {i.status && i.type === 'Epic' ? <span className="muted">{i.status}</span> : null}
        {i.assignees.length ? <span className="author">{i.assignees.join(', ')}</span> : null}
        {i.pr ? (
          <a className="tag tone-violet" href={i.pr.url} target="_blank" rel="noreferrer">
            PR #{i.pr.number}
          </a>
        ) : null}
      </div>
    </li>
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
  const [marker, setMarker] = useStored<string>('hub-tasks-marker', 'open');
  const [section, setSection] = useStored<string>('hub-tasks-section', 'Priority');
  const [text, q, setText] = useSearch();
  const { data, isFetching, error } = useQuery({
    queryKey: ['tasks', marker, section, q, widget?.tasks?.fetchedAt],
    queryFn: () =>
      getJson<TasksAnswer>(
        `/api/tasks?marker=${encodeURIComponent(marker)}&section=${encodeURIComponent(section)}&q=${encodeURIComponent(q)}`,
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
      <div className="browse-bar">
        <SearchBox value={text} onChange={setText} placeholder="Search TASKS.md" />
        <select aria-label="Section" value={section} onChange={(e) => setSection(e.target.value)}>
          <option value="">All sections</option>
          {data?.sections.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name} ({s.open} open)
            </option>
          ))}
        </select>
      </div>
      {error ? <p className="empty tone-danger">Could not load the tasks.</p> : null}
      {!data ? (
        loading
      ) : data.sections.length === 0 ? (
        <p className="empty">TASKS.md isn't read yet.</p>
      ) : (
        <>
          <div className="chips" role="tablist" aria-label="Task state">
            {MARKERS.map((m) => (
              <button
                key={m.key}
                type="button"
                role="tab"
                title={m.title}
                aria-selected={marker === m.key}
                className={`chip${marker === m.key ? ' active' : ''}${count(m.key) ? '' : ' none'}`}
                onClick={() => setMarker(m.key)}
              >
                {m.label} <b>{count(m.key)}</b>
              </button>
            ))}
          </div>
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
                    {section ? `L${t.line}` : t.section}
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

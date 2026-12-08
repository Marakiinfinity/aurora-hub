// A QA's test of an issue (/qa/test/<n>, #101, PR 8): the fix PR's How to
// test steps as a checklist, each step passed, failed, blocked or skipped
// with a note, the build tested and the environment, saved as the tester
// goes, so the run picks up on another device. The QA the board gives the
// issue to runs it; anyone else whose QA access shows it reads the runs.
// From GET /api/qa/test/<n> (src/http/qa-runs.ts).

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { BUILD_MAX, ENVIRONMENT_MAX, NOTE_MAX, NOTES_MAX, progressOf } from '../../src/domain/qa-runs';
import { Shell, Status, useTitle } from './Pages';
import { PersonLink } from './PersonLink';
import { follow, signIn } from './route';
import { Since } from './time';
import type { RunView, StepOutcome, StepResult, TestPage } from './types';

const RESULTS: { value: StepResult; label: string }[] = [
  { value: 'passed', label: 'Passed' },
  { value: 'failed', label: 'Failed' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'skipped', label: 'Skipped' },
];

/** How long a field waits after the last key before it is saved. */
const SAVE_AFTER_MS = 800;

type Field = 'build' | 'environment' | 'notes' | `note-${number}`;

/** A refused change, with the status and the server's code that say why. */
class CallError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

async function call(n: number, method: 'POST' | 'PATCH', path: string, body?: object, keepalive = false) {
  const r = await fetch(`/api/qa/test/${n}/run${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    // Sent even as the tab closes.
    keepalive,
  });
  if (r.status === 401) signIn();
  if (!r.ok) {
    const e = (await r.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new CallError(e?.error ?? `${r.status}`, r.status, e?.code ?? null);
  }
  return r.status === 204 ? null : r.json();
}

/** Of two copies of the same run, the later one: each change adds one to its revision. */
const later = (have: RunView | null | undefined, got: RunView | null) =>
  have && got && have.id === got.id && have.revision > got.revision ? have : got;

export function TestRunPage({ number }: { number: number }) {
  const key = ['qa-test', number];
  const qc = useQueryClient();
  const { data, error } = useQuery<TestPage>({
    queryKey: key,
    staleTime: 10_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(`/api/qa/test/${number}`, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      const got = (await r.json()) as TestPage;
      // A read that started before a save answered doesn't take the save back.
      return { ...got, run: later(qc.getQueryData<TestPage>(key)?.run, got.run) };
    },
  });
  useTitle(`Test #${number}`);
  return (
    <Shell title={`Test #${number}`} github={data?.issue.url}>
      {!data ? (
        <Status error={error} what="this test" invalid="That address names no issue." />
      ) : (
        <TestBody n={number} data={data} queryKey={key} />
      )}
    </Shell>
  );
}

function TestBody({ n, data, queryKey }: { n: number; data: TestPage; queryKey: (string | number)[] }) {
  const qc = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { issue, fix, run } = data;
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      await f();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    act(async () => {
      qc.setQueryData(queryKey, (await call(n, 'POST', '')) as TestPage);
    });
  const drop = () =>
    act(async () => {
      if (!window.confirm('Drop this test? Its results stay in the history.')) return;
      await call(n, 'POST', '/drop');
      await qc.invalidateQueries({ queryKey });
    });
  return (
    <div className="test-run">
      <p className="test-lead">
        <strong>{issue.title}</strong>
        <span className="muted">
          {issue.status ? ` · ${issue.status}` : ''}
          {issue.qa ? ' · given to ' : ' · no QA named'}
          {issue.qa ? <PersonLink login={issue.qa} /> : null}
          {fix ? (
            <>
              {' · fixed by '}
              <a href={fix.url} target="_blank" rel="noreferrer">
                PR #{fix.number}
              </a>
              {fix.mergedAt ? (
                <>
                  {', merged '}
                  <Since at={fix.mergedAt} />
                </>
              ) : (
                ', still open'
              )}
            </>
          ) : null}
        </span>
      </p>
      {message ? (
        <p className="test-error" role="alert">
          {message}
        </p>
      ) : null}
      {data.mayTest && run ? (
        <RunForm key={run.id} n={n} data={data} run={run} queryKey={queryKey} />
      ) : data.mayTest ? (
        <section className="card test-start">
          <p className="test-start-text">
            {fix?.steps.length
              ? `${fix.steps.length} step${fix.steps.length === 1 ? '' : 's'} from PR #${fix.number}, each with what to expect.`
              : fix?.notApplicable
                ? `PR #${fix.number} has no steps: “${fix.notApplicable}”. Follow the issue.`
                : 'No steps from a fix PR: follow the issue, and note what you did.'}
          </p>
          <p className="test-start-text muted">
            Each result is saved as you go: you can carry on from another device.
            {data.builds[0] ? ` It starts on ${data.builds[0].tag}.` : ''}
          </p>
          <button type="button" className="button primary test-start-button" disabled={busy} onClick={start}>
            Start test
          </button>
        </section>
      ) : run ? (
        // Theirs, though the issue is no longer given to them: closed, or the board names another QA.
        <section className="card test-start" aria-label="Your test">
          <p className="test-start-text">
            This issue is no longer given to you to test. Your test stays under way, as you left it, until you drop it.
          </p>
          <History runs={[run]} />
          <button type="button" className="button test-start-button" disabled={busy} onClick={drop}>
            Drop this test
          </button>
        </section>
      ) : (
        <p className="muted">Only the QA the board gives this issue to, with the qa-assigned label, runs its test.</p>
      )}
      {data.history.length ? <History runs={data.history} title="Runs" /> : null}
    </div>
  );
}

const withPending = (outcomes: StepOutcome[], pending: ReadonlyMap<number, StepResult | null>) =>
  outcomes.map((o, i) => (pending.has(i) ? { ...o, result: pending.get(i) ?? null } : o));

function RunForm({
  n,
  data,
  run,
  queryKey,
}: {
  n: number;
  data: TestPage;
  run: RunView;
  queryKey: (string | number)[];
}) {
  const qc = useQueryClient();
  // What is typed but not saved yet, by field: shown over the saved run until it is.
  const [drafts, setDrafts] = useState<Partial<Record<Field, string>>>({});
  // Results clicked whose save hasn't answered yet: shown over the saved run.
  const [pending, setPending] = useState<ReadonlyMap<number, StepResult | null>>(new Map());
  // Fields whose last save failed: kept, with Try again.
  const [unsaved, setUnsaved] = useState<ReadonlySet<Field>>(new Set());
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const timers = useRef(new Map<Field, ReturnType<typeof setTimeout>>());
  const latest = useRef(drafts);
  latest.current = drafts;
  const shown = useRef(run);
  shown.current = run;

  // An answer older than what the page has (saves answered out of order) doesn't take it back.
  const keep = (r: RunView) => qc.setQueryData<TestPage>(queryKey, (d) => (d ? { ...d, run: later(d.run, r) } : d));
  // The step each note was typed for, as the page showed it then: its save names that one.
  const typedFor = useRef(new Map<Field, { index: number; words: string; expect: string }>());
  const patch = async (body: object) => {
    // A read started before this save would bring the run back as it was.
    await qc.cancelQueries({ queryKey });
    setSaving((s) => s + 1);
    try {
      keep((await call(n, 'PATCH', '', body)) as RunView);
      setSavedAt(new Date().toISOString());
    } finally {
      setSaving((s) => s - 1);
    }
  };
  /** A step's change names the step: one moved by another device is refused, never put on another. */
  const stepOf = (index: number) => ({
    index,
    words: shown.current.steps[index]?.step ?? '',
    expect: shown.current.steps[index]?.expect ?? '',
  });
  const bodyOf = (f: Field, value: string) =>
    f.startsWith('note-')
      ? { step: { ...(typedFor.current.get(f) ?? stepOf(Number(f.slice(5)))), note: value } }
      : { [f]: value };
  /** The run moved to other steps, or ended, meanwhile: read it again, and say so. */
  const moved = (e: unknown) => {
    if (!(e instanceof CallError) || e.status !== 409) return false;
    setError(e.message);
    void qc.invalidateQueries({ queryKey });
    return true;
  };
  const forget = (f: Field) => {
    typedFor.current.delete(f);
    setDrafts((d) => {
      const { [f]: _, ...rest } = d;
      return rest;
    });
    setUnsaved((u) => without(u, f));
  };
  const without = <T,>(set: ReadonlySet<T>, x: T) => new Set([...set].filter((y) => y !== x));
  /** Whether `f` is saved (or had nothing to save). */
  const save = async (f: Field): Promise<boolean> => {
    clearTimeout(timers.current.get(f));
    timers.current.delete(f);
    const value = latest.current[f];
    if (value === undefined) return true;
    try {
      await patch(bodyOf(f, value));
      setUnsaved((u) => without(u, f));
      setError(null);
      // Saved: the run has it now, unless more was typed meanwhile.
      setDrafts((d) => {
        if (d[f] !== value) return d;
        typedFor.current.delete(f);
        const { [f]: _, ...rest } = d;
        return rest;
      });
      return true;
    } catch (e) {
      // Its step is another one now, or the test ended: the note would land on the wrong step.
      if (moved(e)) {
        forget(f);
        return false;
      }
      setUnsaved((u) => new Set([...u, f]));
      setError((e as Error).message);
      return false;
    }
  };
  /** Everything typed, saved first: false when something couldn't be. */
  const saveAll = async () => (await Promise.all((Object.keys(latest.current) as Field[]).map(save))).every(Boolean);
  const type = (f: Field, value: string) => {
    if (f.startsWith('note-') && !typedFor.current.has(f)) typedFor.current.set(f, stepOf(Number(f.slice(5))));
    setDrafts((d) => ({ ...d, [f]: value }));
    clearTimeout(timers.current.get(f));
    timers.current.set(
      f,
      setTimeout(() => void save(f), SAVE_AFTER_MS),
    );
  };
  // Leaving the page, or closing the tab, sends what is still waiting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once; it reads the latest drafts through refs.
  useEffect(() => {
    const pendingTimers = timers.current;
    const flush = () => {
      for (const [f, value] of Object.entries(latest.current) as [Field, string | undefined][]) {
        clearTimeout(pendingTimers.get(f));
        pendingTimers.delete(f);
        if (value !== undefined) void call(n, 'PATCH', '', bodyOf(f, value), true).catch(() => {});
      }
    };
    // Back from the browser's page cache: what was flushed is the server's now.
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      typedFor.current.clear();
      setDrafts({});
      setUnsaved(new Set());
      void qc.invalidateQueries({ queryKey });
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('pageshow', back);
      flush();
    };
  }, []);
  const value = (f: Field, saved: string) => drafts[f] ?? saved;
  const setResult = async (index: number, result: StepResult | null) => {
    // At once on the page; the server's answer replaces it.
    setPending((p) => new Map(p).set(index, result));
    try {
      await patch({ step: { ...stepOf(index), result } });
      setError(null);
    } catch (e) {
      if (!moved(e)) {
        setError((e as Error).message);
        void qc.invalidateQueries({ queryKey });
      }
    } finally {
      setPending((p) => {
        if (p.get(index) !== result) return p;
        const next = new Map(p);
        next.delete(index);
        return next;
      });
    }
  };
  const retry = () => {
    for (const f of unsaved) void save(f);
  };
  const takeNewSteps = async () => {
    setError(null);
    try {
      // What is typed goes first, onto the steps it was typed for.
      if (!(await saveAll())) return;
      const got = (await call(n, 'POST', '/steps')) as { run: RunView; kept: number; cleared: number };
      qc.setQueryData<TestPage>(queryKey, (d) => (d ? { ...d, run: got.run, newSteps: null } : d));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const drop = async () => {
    if (!window.confirm('Drop this test? Its results stay in the history, and a new test starts empty.')) return;
    setError(null);
    try {
      if (!(await saveAll())) return;
      await call(n, 'POST', '/drop');
      await qc.invalidateQueries({ queryKey });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const outcomes = withPending(run.outcomes, pending);
  const progress = progressOf(outcomes);
  const fixNumber = run.prNumber ?? data.fix?.number;
  const waiting = saving > 0 || (Object.keys(drafts) as Field[]).some((f) => !unsaved.has(f));
  const next = data.newSteps;
  const count = (k: number) => (k ? `${k} step${k === 1 ? '' : 's'}` : 'no steps');
  return (
    <section className="card test-form" aria-label="Your test">
      {next ? (
        <div className="test-changed" role="status">
          <span>
            {next.pr !== run.prNumber
              ? `PR #${next.pr} now fixes it, with ${count(next.steps.length)}.`
              : `PR #${next.pr}'s How to test changed since you started (${count(next.steps.length)} now).`}
          </span>
          <button type="button" className="button" onClick={takeNewSteps}>
            Use the new steps
          </button>
          <span className="muted">Steps whose words and Expect didn't change keep their result.</span>
        </div>
      ) : null}
      <div className="test-fields">
        <label className="test-field">
          <span>Build</span>
          <input
            list={`builds-${n}`}
            value={value('build', run.build)}
            maxLength={BUILD_MAX}
            placeholder="The build you test"
            onChange={(e) => type('build', e.target.value)}
            onBlur={() => void save('build')}
          />
          <datalist id={`builds-${n}`}>
            {data.builds.map((b) => (
              <option key={b.tag} value={b.tag}>
                {b.kind === 'nightly' ? 'Nightly' : 'Stable'}
              </option>
            ))}
          </datalist>
        </label>
        <label className="test-field">
          <span>Environment</span>
          <input
            value={value('environment', run.environment)}
            maxLength={ENVIRONMENT_MAX}
            placeholder="OS, grid or region"
            onChange={(e) => type('environment', e.target.value)}
            onBlur={() => void save('environment')}
          />
        </label>
      </div>
      {run.steps.length ? (
        <ol className="test-steps">
          {run.steps.map((s, i) => {
            const o = outcomes[i] ?? { result: null, note: '' };
            const f: Field = `note-${i}`;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a step's place is its identity in a run.
              <li key={i} className={o.result ? `test-step ${o.result}` : 'test-step'}>
                <div className="test-step-text">
                  <span>
                    <span className="test-step-number">{i + 1}.</span> {s.step}
                  </span>
                  {s.expect ? <span className="test-expect">Expect: {s.expect}</span> : null}
                </div>
                <fieldset className="segmented test-results" aria-label={`Step ${i + 1}'s result`}>
                  {RESULTS.map((r) => (
                    <label key={r.value} className={o.result === r.value ? `active ${r.value}` : ''}>
                      <input
                        type="radio"
                        name={`step-${i}`}
                        value={r.value}
                        checked={o.result === r.value}
                        onChange={() => void setResult(i, r.value)}
                        // Clicking the one picked takes it back.
                        onClick={() => {
                          if (o.result === r.value) void setResult(i, null);
                        }}
                      />
                      {r.label}
                    </label>
                  ))}
                </fieldset>
                <input
                  className="test-note"
                  aria-label={`Step ${i + 1}'s note`}
                  value={value(f, o.note)}
                  maxLength={NOTE_MAX}
                  placeholder="Note"
                  onChange={(e) => type(f, e.target.value)}
                  onBlur={() => void save(f)}
                />
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="muted">
          {fixNumber ? `PR #${fixNumber} gives no steps` : 'No fix PR gives steps'}: follow the issue, and note what you
          did below.
        </p>
      )}
      <label className="test-notes">
        <span>Notes</span>
        <textarea
          value={value('notes', run.notes)}
          maxLength={NOTES_MAX}
          rows={4}
          placeholder="What you saw, what you tried beyond the steps"
          onChange={(e) => type('notes', e.target.value)}
          onBlur={() => void save('notes')}
        />
      </label>
      <footer className="test-foot">
        {progress.total ? (
          <span>
            {progress.done} of {count(progress.total)} done
          </span>
        ) : null}
        <span className={error ? 'test-error' : 'muted'} role="status">
          {error ? (
            `Not saved: ${error}`
          ) : waiting ? (
            'Saving…'
          ) : savedAt ? (
            <>
              Saved <Since at={savedAt} />
            </>
          ) : (
            <>
              Started <Since at={run.startedAt} />
            </>
          )}
        </span>
        {unsaved.size ? (
          <button type="button" className="button" onClick={retry}>
            Try again
          </button>
        ) : null}
        <span className="spacer" />
        <a className="button" href="/qa" onClick={follow('/qa')}>
          Back to the bench
        </a>
        <button type="button" className="button" onClick={drop}>
          Drop this test
        </button>
      </footer>
    </section>
  );
}

const RESULT_LABEL: Record<StepResult, string> = {
  passed: 'passed',
  failed: 'failed',
  blocked: 'blocked',
  skipped: 'skipped',
};

function History({ runs, title }: { runs: RunView[]; title?: string }) {
  return (
    <section
      className={title ? 'card test-history' : 'test-history'}
      aria-label={title ? 'Runs of this issue' : undefined}
    >
      {title ? <h3 className="test-history-title">{title}</h3> : null}
      <ul className="test-history-list">
        {runs.map((r) => (
          <li key={r.id}>
            <details>
              <summary className="test-history-run">
                <PersonLink login={r.login} />
                {` · ${r.state === 'open' ? 'under way' : 'dropped'}`}
                {r.progress.total ? ` · ${r.progress.done} of ${r.progress.total} steps` : ''}
                {r.build ? ` · ${r.build}` : ''}
                {' · started '}
                <Since at={r.startedAt} />
              </summary>
              {r.environment ? <p className="muted">{r.environment}</p> : null}
              {r.steps.length ? (
                <ol className="test-history-steps">
                  {r.steps.map((s, i) => {
                    const o = r.outcomes[i];
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a step's place is its identity in a run.
                      <li key={i} className="test-history-step">
                        <span>{s.step}</span>
                        <span className={o?.result ? `test-result ${o.result}` : 'test-result muted'}>
                          {o?.result ? RESULT_LABEL[o.result] : 'no result'}
                          {o?.note ? `: ${o.note}` : ''}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : null}
              {r.notes ? <p className="test-history-notes">{r.notes}</p> : null}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

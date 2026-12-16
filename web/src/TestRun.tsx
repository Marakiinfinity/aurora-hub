// A QA's test of an issue (/qa/test/<n>, #101, PR 8): the fix PR's How to
// test steps as a checklist, each step passed, failed, blocked or skipped
// with a note, the build tested and the environment, saved as the tester
// goes, so the run picks up on another device. The QA the board gives the
// issue to runs it; anyone else whose QA access shows it reads the runs.
// Its report, Pass or Fail, is posted from here as the tester's comment
// (#101, PR 9a). When the fix PR gives no steps, the QA has the Hub draft
// them (src/qa/steps-drafter.ts). From GET /api/qa/test/<n>
// (src/http/qa-runs.ts).

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { draftProblems } from '../../src/domain/draft-check';
import {
  BUILD_MAX,
  ENVIRONMENT_MAX,
  NOTE_MAX,
  NOTES_MAX,
  noPass,
  progressOf,
  reportDraft,
  stepsChanged,
  type Verdict,
  verdictHead,
  withVerdict,
} from '../../src/domain/qa-runs';
import { HINT_MAX } from '../../src/domain/steps-draft';
import { ConfirmLine } from './ConfirmLine';
import { Shell, Status, useTitle } from './Pages';
import { PersonLink } from './PersonLink';
import { follow, signIn } from './route';
import { openSettingsAt } from './Settings';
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
    const e = (await r.json().catch(() => null)) as {
      error?: string;
      code?: string;
      problems?: { found: string; why: string }[];
    } | null;
    // The draft check's findings, named: what to take out.
    const found = e?.problems?.map((p) => `“${p.found}”: ${p.why}`).join('; ');
    throw new CallError(`${e?.error ?? r.status}${found ? ` (${found})` : ''}`, r.status, e?.code ?? null);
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
    // Steps the Hub drafts in the background: asked again until they are there, or failed.
    refetchInterval: (q) => (q.state.data?.draftRun?.state === 'running' ? 3_000 : false),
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
  // The QA page is a QA's Test bench, everyone else's QA (their sidebar's names).
  const roles = useQuery<{ roles?: string[] }>({ queryKey: ['me'], enabled: false }).data?.roles;
  const qaPage = roles?.includes('qa') ? 'the Test bench' : 'the QA page';
  return (
    <Shell lead={`Test #${number}`} github={data?.issue.url}>
      {!data ? (
        (error as Error | null)?.message === '404' ? (
          // The server answers 404 for an issue outside the reader's QA work: say so, and the way back.
          <p className="empty">
            This test isn't in your QA work: it's someone else's, or the issue isn't a QA one.{' '}
            <a className="prose-link" href="/qa" onClick={follow('/qa')}>
              Back to {qaPage}
            </a>
          </p>
        ) : (
          <Status error={error} what="this test" invalid="That address names no issue." />
        )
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
  // Drop asks on a line in place first (docs/design.md): its results stay, but the test ends.
  const [asking, setAsking] = useState(false);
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
      setAsking(false);
      await call(n, 'POST', '/drop');
      await qc.invalidateQueries({ queryKey });
    });
  return (
    <div className="test-run">
      {/* Each part ends with its own separator, so a wrapped line never starts with one (style.css .test-lead). */}
      <p className="test-lead">
        <strong>{issue.title}</strong>
        {issue.status ? <span className="muted">{issue.status}</span> : null}
        <span className="muted">
          {issue.qa ? (
            <>
              given to <PersonLink login={issue.qa} />
            </>
          ) : (
            'no QA named'
          )}
        </span>
        {fix ? (
          <span className="muted">
            {'fixed by '}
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
          </span>
        ) : null}
      </p>
      {message ? (
        <p className="test-error" role="alert">
          {message}
        </p>
      ) : null}
      {data.drafting ? <DraftSteps n={n} data={data} queryKey={queryKey} /> : null}
      {data.mayTest && run ? (
        <RunForm key={run.id} n={n} data={data} run={run} queryKey={queryKey} />
      ) : data.mayTest ? (
        <section className="card test-start">
          <p className="test-start-text">
            {fix?.steps.length
              ? `${fix.steps.length} step${fix.steps.length === 1 ? '' : 's'} from PR #${fix.number}, each with what to expect.`
              : data.drafted
                ? `The ${data.drafted.steps.length} step${data.drafted.steps.length === 1 ? '' : 's'} the Hub drafted, each with what to expect: check them against the issue as you go.`
                : fix?.notApplicable
                  ? `PR #${fix.number} has no steps: “${fix.notApplicable}”. Follow the issue.`
                  : data.drafting
                    ? // The drafting card above says there are none: this one only offers the other way.
                      'Or start without steps: follow the issue and note what you did.'
                    : 'No steps from a fix PR: follow the issue, and note what you did.'}
          </p>
          {fix?.steps.length ? (
            // Read them before starting: starting is a write.
            <details className="bench-steps">
              <summary className="fold">The steps</summary>
              <ol>
                {fix.steps.map((s) => (
                  <li key={s.number}>
                    <span>{s.step}</span>
                    {s.expect ? <span className="bench-expect">Expect: {s.expect}</span> : null}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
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
          {asking ? (
            <ConfirmLine
              text="Drop this test? Its results stay in the history."
              yes="Drop it"
              busy={busy}
              onYes={drop}
              onNo={() => setAsking(false)}
            />
          ) : (
            <button type="button" className="button test-start-button" disabled={busy} onClick={() => setAsking(true)}>
              Drop this test
            </button>
          )}
        </section>
      ) : (
        <p className="muted">Only the QA the board gives this issue to, with the qa-assigned label, runs its test.</p>
      )}
      {data.history.length ? <History runs={data.history} title="Runs" /> : null}
    </div>
  );
}

/**
 * The Hub's steps, when the fix PR gives none: drafted from the issue, its
 * comments and the PR's changes at the QA's ask, redrafted with a hint of
 * what to focus on. Said to be the Hub's, never the PR author's. A test
 * under way is offered them as new steps.
 */
function DraftSteps({ n, data, queryKey }: { n: number; data: TestPage; queryKey: (string | number)[] }) {
  const qc = useQueryClient();
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = data.drafted;
  const running = data.draftRun?.state === 'running';
  const failed = data.draftRun?.state === 'failed' ? data.draftRun.error : null;
  const from = data.fix ? `the issue, its comments and PR #${data.fix.number}'s changes` : 'the issue and its comments';
  const draft = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/qa/test/${n}/steps`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hint: hint.trim() || null }),
      });
      if (r.status === 401) signIn();
      if (!r.ok)
        throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `${r.status}`);
      const got = (await r.json()) as TestPage;
      // A save answered meanwhile stays: the later run wins. The page then asks until the draft is done.
      qc.setQueryData<TestPage>(queryKey, (have) => ({ ...got, run: later(have?.run, got.run) }));
      setHint('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card test-draft" aria-label="Drafted steps">
      <p className="test-start-text">
        {d ? (
          <>
            {`${d.steps.length} step${d.steps.length === 1 ? '' : 's'} drafted by the Hub from ${d.prNumber ? `PR #${d.prNumber}` : 'the issue'}, asked by `}
            <PersonLink login={d.by} /> <Since at={d.at} />
            {d.hint ? ` · focus: “${d.hint}”` : ''}. Not written by the PR's author: check them against the issue.
          </>
        ) : (
          `${data.fix ? `PR #${data.fix.number} gives no test steps.` : 'No PR gives test steps.'} The Hub can draft them from ${from}.`
        )}
      </p>
      {d && !data.run ? (
        <details className="bench-steps">
          <summary className="fold">The drafted steps</summary>
          <ol>
            {d.steps.map((s) => (
              <li key={s.number}>
                <span>{s.step}</span>
                {s.expect ? <span className="bench-expect">Expect: {s.expect}</span> : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      <div className="test-draft-ask">
        <input
          value={hint}
          maxLength={HINT_MAX}
          disabled={busy || running}
          placeholder="What to focus on (optional)"
          aria-label="What to focus on"
          onChange={(e) => setHint(e.target.value)}
        />
        <button type="button" className="button" disabled={busy || running} onClick={draft}>
          {busy || running ? 'Drafting…' : d ? 'Redraft' : 'Draft test steps'}
        </button>
      </div>
      {running && data.draftRun?.state === 'running' ? (
        <p className="muted test-start-text" role="status">
          Reading the issue and the changes, started <Since at={data.draftRun.since} />: this takes a minute or two. You
          can leave the page; the steps will be here.
        </p>
      ) : null}
      {error || failed ? (
        <p className="test-error" role="alert">
          {error ?? failed}
        </p>
      ) : null}
    </section>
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
  // Start over asks on a line under the footer first: nothing is posted, the test is set aside.
  const [asking, setAsking] = useState(false);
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
  // Testers took "Drop" for "done" (the QA's feedback, 2026-12-11): it says what it costs, and where finishing is.
  const drop = async () => {
    setAsking(false);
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
            {next.drafted && next.pr !== run.prNumber && !stepsChanged(run.steps, next.steps)
              ? `PR #${next.pr} now fixes it, with no steps of its own: the Hub's drafted steps stay.`
              : next.drafted
                ? `The Hub drafted ${count(next.steps.length)} for this test.`
                : next.pr !== run.prNumber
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
      {data.report ? (
        <Report
          n={n}
          data={data}
          run={run}
          queryKey={queryKey}
          ready={!next && !waiting && !unsaved.size}
          saveAll={saveAll}
          state={{
            build: value('build', run.build),
            environment: value('environment', run.environment),
            notes: value('notes', run.notes),
            outcomes: outcomes.map((o, i) => ({ ...o, note: value(`note-${i}`, o.note) })),
          }}
        />
      ) : null}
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
        <a className="button" href="/qa" onClick={follow('/qa')} title="Your results are saved: carry on any time">
          Back to the Test bench
        </a>
        <button
          type="button"
          className="button"
          onClick={() => setAsking(true)}
          title="Set this test aside, unposted, and begin an empty one"
        >
          Start over
        </button>
      </footer>
      {asking ? (
        <ConfirmLine
          text="Start over? Nothing is posted: this test is kept in the issue's Runs as dropped, and a new one starts empty. To finish it instead, post your report, Pass or Fail."
          yes="Start over"
          onYes={() => void drop()}
          onNo={() => setAsking(false)}
        />
      ) : null}
    </section>
  );
}

/** The report's heading: posting it is how a test ends, which the footer's buttons are not. */
const FINISH = 'Done testing? Post your report';

/**
 * Their report: Pass or Fail, the text the Hub drafts from the checklist for
 * them to edit, and what the verdict does on GitHub once posted as them.
 */
function Report({
  n,
  data,
  run,
  queryKey,
  ready,
  saveAll,
  state,
}: {
  n: number;
  data: TestPage;
  run: RunView;
  queryKey: (string | number)[];
  /** Nothing waiting: no new steps to take, every field saved. */
  ready: boolean;
  saveAll: () => Promise<boolean>;
  /** The checklist as the page shows it, typed text included. */
  state: { build: string; environment: string; notes: string; outcomes: StepOutcome[] };
}) {
  const qc = useQueryClient();
  const info = data.report;
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  /** Their own text once they change it; until then the draft follows the checklist as it changes. */
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Their agent's drafted report put in, by when it was written: once, while they haven't started their own. */
  const [loaded, setLoaded] = useState<string | null>(null);
  const draft = info?.draft ?? null;
  if (draft?.verdict && draft.at !== loaded && edited === null) {
    setLoaded(draft.at);
    // A Pass the checklist no longer allows (a step failed since): the text waits for their verdict.
    setVerdict(draft.verdict === 'pass' && noPass(state.outcomes) ? null : draft.verdict);
    setEdited(draft.text);
  }
  const discard = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/issues/${n}/draft/discard`, { method: 'POST' });
      if (r.status === 401) signIn();
      if (!r.ok && r.status !== 404) throw new Error(`${r.status}`);
      setEdited(null);
      setVerdict(null);
      void qc.invalidateQueries({ queryKey });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!info) return null;
  if (info.posting !== 'on')
    return (
      <section className="test-report" aria-label="Report">
        <h3 className="test-report-title">{FINISH}</h3>
        {info.posting === 'grant' ? (
          <div className="test-report-callout">
            <span>
              To finish, post your report, Pass or Fail, on the issue. You post it from here once you let the Hub
              comment as you: you allow it once, in Settings.
            </span>
            <button type="button" className="button primary" onClick={() => openSettingsAt('github')}>
              Allow it in Settings
            </button>
          </div>
        ) : (
          // A switch of the server's (writes.issues), not the tester's: allowing the Hub in Settings doesn't change it.
          <div className="test-report-callout">
            <span>
              Posting reports from the Hub is turned off on this server, whatever your Settings say: ask whoever runs
              the Hub to turn it on. Until then, to finish, write your report, Pass or Fail, as a comment on{' '}
              <a href={data.issue.url} target="_blank" rel="noreferrer">
                the issue on GitHub
              </a>
              .
            </span>
          </div>
        )}
      </section>
    );
  const draftOf = (v: Verdict) =>
    reportDraft({ verdict: v, fixes: info.fixes, steps: run.steps, drafted: run.drafted, ...state });
  // Pass needs a clean checklist, as the page shows it now (the server checks the saved one).
  const whyNot = noPass(state.outcomes);
  const drafted = verdict ? draftOf(verdict) : '';
  const text = edited ?? drafted;
  const pick = (v: Verdict) => {
    setVerdict(v);
    setError(null);
    // Their own text stays theirs, its verdict line made the new one's.
    if (edited !== null) setEdited(withVerdict(edited, v));
  };
  // Their text no longer says the verdict it will be posted with.
  const otherVerdict = !!verdict && edited !== null && !edited.includes(verdictHead(verdict));
  const problems = draftProblems(text);
  const post = async () => {
    if (!verdict) return;
    setBusy(true);
    setError(null);
    try {
      // The report is of the checklist as saved: what is typed goes first.
      if (!(await saveAll())) return;
      qc.setQueryData(queryKey, (await call(n, 'POST', '/report', { verdict, text })) as TestPage);
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof CallError && e.status === 409) void qc.invalidateQueries({ queryKey });
    } finally {
      setBusy(false);
    }
  };
  const plan = verdict ? info.plan[verdict].says : null;
  return (
    <section className="test-report" aria-label="Report">
      <h3 className="test-report-title">{FINISH}</h3>
      {verdict ? null : (
        <p className="hint">
          Pick Pass or Fail: the Hub drafts your report from your checklist, you read it, then post it on the issue as
          you. That finishes the test.
        </p>
      )}
      {draft && draft.at === loaded ? (
        <div className="draft-from-agent" role="status">
          <span>
            {draft.via === 'agent' ? 'Your agent drafted' : 'You drafted'} this report <Since at={draft.at} />. Read it
            against your checklist before you post: it goes out as you.
          </span>
          <button type="button" className="button" disabled={busy} onClick={() => void discard()}>
            Discard the draft
          </button>
        </div>
      ) : null}
      <fieldset className="segmented test-verdict" aria-label="Verdict">
        {(['pass', 'fail'] as const).map((v) => (
          <label
            key={v}
            className={
              verdict === v ? `active ${v === 'pass' ? 'passed' : 'failed'}` : v === 'pass' && whyNot ? 'disabled' : ''
            }
            title={v === 'pass' && whyNot ? whyNot : undefined}
          >
            <input
              type="radio"
              name={`verdict-${n}`}
              value={v}
              checked={verdict === v}
              disabled={v === 'pass' && !!whyNot}
              onChange={() => pick(v)}
            />
            {v === 'pass' ? 'Pass' : 'Fail'}
          </label>
        ))}
      </fieldset>
      {whyNot ? <p className="hint">{whyNot}.</p> : null}
      {verdict === 'pass' && whyNot ? null : verdict ? (
        <>
          <p className="hint test-report-plan">{plan}</p>
          <textarea
            className="test-report-text"
            aria-label="Report text"
            value={text}
            rows={Math.min(24, Math.max(8, text.split('\n').length + 1))}
            onChange={(e) => setEdited(e.target.value)}
          />
          {otherVerdict ? (
            <p className="hint tone-warn">
              Your text doesn't start with {verdict === 'pass' ? 'Pass' : 'Fail'}, the verdict it is posted with.
            </p>
          ) : null}
          {problems.length ? (
            <ul className="draft-problems tone-warn">
              {problems.map((p) => (
                <li key={p.found}>
                  “{p.found}”: {p.why}. Take it out to post.
                </li>
              ))}
            </ul>
          ) : null}
          <div className="test-report-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy || !ready || !text.trim() || problems.length > 0}
              onClick={() => void post()}
            >
              Post {verdict === 'pass' ? 'Pass' : 'Fail'}
            </button>
            {edited !== null && edited !== drafted ? (
              <button type="button" className="button" onClick={() => setEdited(null)}>
                Redraft from the checklist
              </button>
            ) : null}
            <span className="hint">
              {data.newSteps ? 'Use the new steps first.' : 'Posted on GitHub as you; screenshots go on GitHub.'}
            </span>
          </div>
          {error ? (
            <p className="test-error" role="alert">
              Not posted: {error}
            </p>
          ) : null}
        </>
      ) : null}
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
              <summary className="fold test-history-run">
                <PersonLink login={r.login} />
                {` · ${r.state === 'open' ? 'under way' : r.state === 'dropped' ? 'dropped' : r.verdict === 'pass' ? 'Pass' : 'Fail'}`}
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
              {r.report ? <ReportState report={r.report} /> : null}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where a reported run's comment is: on its way, posted (with its link), or not posted, with why. */
function ReportState({ report }: { report: NonNullable<RunView['report']> }) {
  if (report.state === 'done' && report.url)
    return (
      <p className="test-history-report">
        <a href={report.url} target="_blank" rel="noreferrer">
          The report on GitHub
        </a>
      </p>
    );
  if (report.state === 'queued' || report.state === 'sending')
    return <p className="test-history-report muted">The report is on its way to GitHub.</p>;
  return (
    <p className="test-history-report test-error">
      The report was not posted{report.error ? `: ${report.error}` : ''}. Post it on GitHub, or test again.
    </p>
  );
}

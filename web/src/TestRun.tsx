// A QA's test of an issue (/qa/test/<n>, #101, PR 8): the fix PR's How to
// test steps as a checklist, each step passed, failed, blocked or skipped
// with a note, the build tested and the environment, saved as the tester
// goes, so the run picks up on another device. The QA the board gives the
// issue to runs it; anyone else whose QA access shows it reads the runs.
// From GET /api/qa/test/<n> (src/http/qa-runs.ts).

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Shell, Status, useTitle } from './Pages';
import { PersonLink } from './PersonLink';
import { follow, signIn } from './route';
import { Since } from './time';
import type { RunView, StepResult, TestPage } from './types';

const RESULTS: { value: StepResult; label: string }[] = [
  { value: 'passed', label: 'Passed' },
  { value: 'failed', label: 'Failed' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'skipped', label: 'Skipped' },
];

/** How long a field waits after the last key before it is saved. */
const SAVE_AFTER_MS = 800;

type Field = 'build' | 'environment' | 'notes' | `note-${number}`;

async function call(n: number, method: 'POST' | 'PATCH', path: string, body?: object) {
  const r = await fetch(`/api/qa/test/${n}/run${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) signIn();
  if (!r.ok) {
    const e = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(e?.error ?? `${r.status}`);
  }
  return r.status === 204 ? null : r.json();
}

export function TestRunPage({ number }: { number: number }) {
  const key = ['qa-test', number];
  const { data, error } = useQuery<TestPage>({
    queryKey: key,
    staleTime: 10_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(`/api/qa/test/${number}`, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as TestPage;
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
      {!data.mayTest ? (
        <p className="muted">
          {issue.qa ? `Given to ${issue.qa}: only they run this test.` : 'No QA is named on the board for it yet.'}
        </p>
      ) : run ? (
        <RunForm n={n} data={data} run={run} queryKey={queryKey} />
      ) : (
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
      )}
      {data.history.length ? <History runs={data.history} /> : null}
    </div>
  );
}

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
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const timers = useRef(new Map<Field, ReturnType<typeof setTimeout>>());
  const latest = useRef(drafts);
  latest.current = drafts;
  const keep = (r: RunView) => qc.setQueryData<TestPage>(queryKey, (d) => (d ? { ...d, run: r } : d));

  const patch = async (body: object) => {
    setSaving((s) => s + 1);
    setError(null);
    try {
      keep((await call(n, 'PATCH', '', body)) as RunView);
      setSavedAt(new Date().toISOString());
    } catch (e) {
      setError((e as Error).message);
      throw e;
    } finally {
      setSaving((s) => s - 1);
    }
  };
  const bodyOf = (f: Field, value: string) =>
    f.startsWith('note-') ? { step: { index: Number(f.slice(5)), note: value } } : { [f]: value };
  const save = (f: Field) => {
    clearTimeout(timers.current.get(f));
    timers.current.delete(f);
    const value = latest.current[f];
    if (value === undefined) return;
    patch(bodyOf(f, value))
      .then(() =>
        // Saved: the run has it now, unless more was typed meanwhile.
        setDrafts((d) => {
          if (d[f] !== value) return d;
          const { [f]: _, ...rest } = d;
          return rest;
        }),
      )
      .catch(() => {});
  };
  const type = (f: Field, value: string) => {
    setDrafts((d) => ({ ...d, [f]: value }));
    clearTimeout(timers.current.get(f));
    timers.current.set(
      f,
      setTimeout(() => save(f), SAVE_AFTER_MS),
    );
  };
  // Leaving the page saves what is still waiting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on leaving.
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const [f, t] of pending) {
        clearTimeout(t);
        const value = latest.current[f];
        if (value !== undefined) void call(n, 'PATCH', '', bodyOf(f, value)).catch(() => {});
      }
    };
  }, []);
  const value = (f: Field, saved: string) => drafts[f] ?? saved;
  const setResult = (index: number, result: StepResult | null) => {
    // At once on the page; the server's answer replaces it.
    keep({
      ...run,
      outcomes: run.outcomes.map((o, i) => (i === index ? { ...o, result } : o)),
    });
    patch({ step: { index, result } }).catch(() => qc.invalidateQueries({ queryKey }));
  };
  const takeNewSteps = async () => {
    setError(null);
    try {
      const got = (await call(n, 'POST', '/steps')) as { run: RunView; kept: number; cleared: number };
      qc.setQueryData<TestPage>(queryKey, (d) => (d ? { ...d, run: got.run, newSteps: null } : d));
      setDrafts({});
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const drop = async () => {
    if (!window.confirm('Drop this test? Its results stay in the history, and a new test starts empty.')) return;
    setError(null);
    try {
      await call(n, 'POST', '/drop');
      await qc.invalidateQueries({ queryKey });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const fixNumber = run.prNumber ?? data.fix?.number;
  return (
    <section className="card test-form" aria-label="Your test">
      {data.newSteps ? (
        <div className="test-changed" role="status">
          <span>
            PR #{data.newSteps.pr}'s How to test changed since you started ({data.newSteps.steps.length} step
            {data.newSteps.steps.length === 1 ? '' : 's'} now).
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
            maxLength={200}
            placeholder="The build you test"
            onChange={(e) => type('build', e.target.value)}
            onBlur={() => save('build')}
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
            maxLength={500}
            placeholder="OS, grid or region"
            onChange={(e) => type('environment', e.target.value)}
            onBlur={() => save('environment')}
          />
        </label>
      </div>
      {run.steps.length ? (
        <ol className="test-steps">
          {run.steps.map((s, i) => {
            const o = run.outcomes[i] ?? { result: null, note: '' };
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
                        onChange={() => setResult(i, r.value)}
                        // Clicking the one picked takes it back.
                        onClick={() => {
                          if (o.result === r.value) setResult(i, null);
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
                  maxLength={2000}
                  placeholder="Note"
                  onChange={(e) => type(f, e.target.value)}
                  onBlur={() => save(f)}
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
          maxLength={10_000}
          rows={4}
          placeholder="What you saw, what you tried beyond the steps"
          onChange={(e) => type('notes', e.target.value)}
          onBlur={() => save('notes')}
        />
      </label>
      <footer className="test-foot">
        <span>
          {run.progress.done} of {run.progress.total} step{run.progress.total === 1 ? '' : 's'} done
        </span>
        <span className={error ? 'test-error' : 'muted'} role="status">
          {error ? (
            `Not saved: ${error}`
          ) : saving || Object.keys(drafts).length ? (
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

function History({ runs }: { runs: RunView[] }) {
  return (
    <section className="card test-history" aria-label="Runs of this issue">
      <h3 className="test-history-title">Runs</h3>
      <ul className="test-history-list">
        {runs.map((r) => (
          <li key={r.id}>
            <details>
              <summary className="test-history-run">
                <PersonLink login={r.login} />
                {` · ${r.state === 'open' ? 'under way' : 'dropped'} · ${r.progress.done} of ${r.progress.total} steps`}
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

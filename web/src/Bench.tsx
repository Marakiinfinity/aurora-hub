// A QA's Test bench (the QA page's Mine tab): the latest builds to download,
// then the issues given to them by where the fix is, ready to test in a
// build, not in a build yet, coming their way, each with the fix PR's How to
// test steps (or the Hub's, drafted when the PR gives none); beside them
// the crashes since the nightly and their last 30 days. From GET /api/qa's `bench`
// (src/widgets/bench.ts); a fix's builds are placed by time
// (src/domain/builds.ts).

import { IconCircleCheck, IconDownload } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { askedForSteps, type TestStep } from '../../src/domain/pr-description';
import { follow } from './route';
import { Since } from './time';
import type { BenchItem, BenchModel } from './types';
import { useViewAs } from './viewAs';
import { WorkRow } from './WorkRow';

/** The bench's counts: the page's one lead line (web/src/Pages.tsx QaPage). */
export const benchLead = ({ ready, notInBuild, coming }: BenchModel) =>
  `${ready.length} ready to test · ${notInBuild.length} not in a build yet · ${coming.length} coming your way`;

const HINTS = {
  ready: 'In Waiting Review, given to you, the fix in a published build or no PR to wait for.',
  nobuild: 'The fix merged after the latest builds: the next nightly brings it.',
  coming: 'Given to you, the fix still in review, or not in Waiting Review yet.',
};

export function Bench({
  bench,
  done,
  ever,
  week,
  days,
}: {
  bench: BenchModel;
  done: number;
  /** Done in all: a QA with none lately isn't on their first test. */
  ever: number;
  /** Of `done`, those closed in the last 7 days. */
  week: number;
  days: number;
}) {
  const { ready, notInBuild, coming, latest } = bench;
  const viewed = useViewAs();
  return (
    <div className="bench">
      <section className="bench-builds" aria-label="Latest builds">
        <div className="bench-build">
          <span className="muted">Latest nightly</span>
          {latest.nightly ? (
            <>
              <BuildTag b={latest.nightly} />
              <span className="muted">
                Published <Since at={latest.nightly.publishedAt} />
                {latest.inNightly ? ` · carries ${latest.inNightly} of your fixes` : ''}
              </span>
              <span className="bench-downloads">
                {latest.nightly.assets
                  .filter((a) => a.url)
                  .map((a) => (
                    <a key={a.name} className="button" href={a.url ?? undefined} target="_blank" rel="noreferrer">
                      <IconDownload size={15} aria-hidden />
                      {a.name}
                    </a>
                  ))}
              </span>
            </>
          ) : (
            <span>None published yet</span>
          )}
        </div>
        <div className="bench-build">
          <span className="muted">Latest stable</span>
          {latest.stable ? (
            <>
              <BuildTag b={latest.stable} />
              <span className="muted">
                Published <Since at={latest.stable.publishedAt} />
              </span>
            </>
          ) : (
            <span>None published yet</span>
          )}
        </div>
      </section>
      {bench.elsewhere.length && !viewed ? (
        // No longer on the bench (closed, or given to someone else): theirs to finish or drop.
        <p className="bench-elsewhere">
          Tests left under way:{' '}
          {bench.elsewhere.map((e, k) => (
            <span key={e.number}>
              {k ? ', ' : ''}
              <a href={`/qa/test/${e.number}`} onClick={follow(`/qa/test/${e.number}`)}>
                #{e.number}
              </a>
              {e.total ? ` (${e.done} of ${e.total})` : ''}
            </span>
          ))}
        </p>
      ) : null}
      <div className="bench-grid">
        <div className="bench-main">
          <BenchSection id="ready" title="Ready to test" empty="All caught up: nothing to test now." clear>
            {ready.map((i) => (
              <ReadyRow key={i.number} i={i} drafting={bench.drafting} />
            ))}
          </BenchSection>
          <BenchSection id="nobuild" title="Not in a build yet" empty="Every fix of yours is in a build." clear>
            {notInBuild.map((i) => (
              <WorkRow
                key={i.number}
                kind="test"
                title={i.title}
                number={i.number}
                url={i.url}
                reason={{ text: 'Not in a build yet', tone: 'muted' }}
                detail={fixed(i, ' · expected in the next nightly')}
                since={i.fix?.mergedAt ?? null}
                sinceTitle="Fix merged"
              >
                <TestSteps i={i} drafting={bench.drafting} />
                {/* A run started while it was ready (a build pulled since): it carries on. */}
                {i.run ? (
                  <p className="bench-links">
                    <TestLink i={i} always={false} />
                  </p>
                ) : null}
              </WorkRow>
            ))}
          </BenchSection>
          <BenchSection id="coming" title="Coming your way" empty="Nothing else given to you.">
            {coming.map((i) => (
              <WorkRow
                key={i.number}
                kind="test"
                title={i.title}
                number={i.number}
                url={i.url}
                reason={
                  !i.fix
                    ? { text: 'No PR yet', tone: 'muted' }
                    : i.fix.mergedAt
                      ? { text: 'Fix merged', tone: 'success' }
                      : { text: 'Fix in review', tone: 'muted' }
                }
                detail={[i.fix ? `PR #${i.fix.number}` : null, i.status, i.epic ? `part of ${i.epic}` : null]
                  .filter(Boolean)
                  .join(' · ')}
                since={i.since}
                sinceTitle="Since"
              >
                {i.run ? (
                  <p className="bench-links">
                    <TestLink i={i} always={false} />
                  </p>
                ) : null}
              </WorkRow>
            ))}
          </BenchSection>
        </div>
        <aside className="bench-side" aria-labelledby="bench-side">
          <h2 id="bench-side" className="visually-hidden">
            Around your tests
          </h2>
          <section className="side-panel" aria-labelledby="bench-crashes">
            <h3 id="bench-crashes">{latest.nightly ? 'Crashes since the nightly' : 'Crashes this week'}</h3>
            {bench.crashes.length ? (
              <ul className="bench-crashes">
                {bench.crashes.map((c) => (
                  <li key={c.signature}>
                    <a href={c.url} target="_blank" rel="noreferrer">
                      {c.title}
                    </a>
                    <span className="muted">
                      {/* A new crash is a state, red; one seen before is a fact. */}
                      {c.isNew ? <span className="tone-danger">New signature</span> : 'Seen before'} · {c.reports}{' '}
                      report{c.reports === 1 ? '' : 's'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="stage-clear">
                <IconCircleCheck size={16} className="clear-check" aria-hidden />
                {latest.nightly ? 'No new crash since the nightly.' : 'No crash this week.'}
              </p>
            )}
          </section>
          {/* What they've done: good news, green, with thanks (docs/design.md, Good news). */}
          <section className={`side-panel${done ? ' done-some' : ''}`} aria-labelledby="bench-done">
            <h3 id="bench-done">Your last {days} days</h3>
            {done ? (
              <>
                <p>
                  <b className="done-n">{done}</b> tested and done
                </p>
                <p className="done-kind">{week ? `${week} this week, thank you!` : 'Thank you for every one.'}</p>
              </>
            ) : (
              <p className="muted">
                {ever
                  ? `${ever} tested and done in all: thank you.`
                  : ready.length
                    ? 'Your first test is waiting in Ready to test.'
                    : 'The issues a planner gives you land in Ready to test.'}
              </p>
            )}
          </section>
          <details className="how-fold">
            <summary className="fold how-fold-head">How the bench sorts</summary>
            <dl className="hint">
              <dt>Ready to test</dt>
              <dd>{HINTS.ready}</dd>
              <dt>Not in a build yet</dt>
              <dd>{HINTS.nobuild}</dd>
              <dt>Coming your way</dt>
              <dd>{HINTS.coming}</dd>
            </dl>
            <p className="hint">
              A fix is placed in the first nightly, and the first stable release, published after its PR merged.
            </p>
          </details>
        </aside>
      </div>
    </div>
  );
}

function BenchSection({
  id,
  title,
  empty,
  clear = false,
  children,
}: {
  id: string;
  title: string;
  empty: string;
  /** An empty stage that is good news: a green check before its words (docs/design.md, Good news). */
  clear?: boolean;
  children: ReactNode[];
}) {
  if (!children.length)
    return (
      <p className="stage-empty">
        <b>{title}</b>{' '}
        {clear ? (
          <span className="stage-clear">
            <IconCircleCheck size={16} className="clear-check" aria-hidden />
            {empty}
          </span>
        ) : (
          <span className="muted">{empty}</span>
        )}
      </p>
    );
  return (
    <section className="stage" aria-labelledby={`bench-${id}`}>
      <header className="stage-head">
        <h2 id={`bench-${id}`}>{title}</h2>
        <span className="muted">{children.length}</span>
      </header>
      <ul className="rows">{children}</ul>
    </section>
  );
}

/** A release's name, linked to its page when it has one. */
function BuildTag({ b }: { b: { tag: string; name: string | null; url: string | null } }) {
  const name = b.name ?? b.tag;
  return b.url ? (
    <a className="bench-tag" href={b.url} target="_blank" rel="noreferrer">
      {name}
    </a>
  ) : (
    <span className="bench-tag">{name}</span>
  );
}

/** "PR #20 merged 3 d ago", and what follows. */
function fixed(i: BenchItem, then = ''): ReactNode {
  if (!i.fix) return null;
  return (
    <>
      PR #{i.fix.number}
      {i.fix.mergedAt ? (
        <>
          {' merged '}
          <Since at={i.fix.mergedAt} />
        </>
      ) : null}
      {then}
      {/* Closed at release, before the QA's check (the Viewer's procedure): a Fail reopens it. */}
      {i.closed ? ' · closed at release' : ''}
    </>
  );
}

/** Ready to test: what fixes it, the builds that carry the fix, and where to report. */
function ReadyRow({ i, drafting }: { i: BenchItem; drafting: boolean }) {
  return (
    <WorkRow
      kind="test"
      title={i.title}
      number={i.number}
      url={i.url}
      rail="teal"
      reason={{ text: 'Test it', tone: 'teal' }}
      detail={
        i.fix ? (
          <>
            {fixed(i)}
            {i.nightly ? ` · in ${i.nightly.name ?? i.nightly.tag}` : ''}
            {` · ${i.stable ? `in ${i.stable.name ?? i.stable.tag}` : 'next release'}`}
          </>
        ) : (
          'No PR linked: test on the latest nightly'
        )
      }
      since={i.since}
      sinceTitle="In Waiting Review since"
    >
      <TestSteps i={i} drafting={drafting} />
      <p className="bench-links">
        <TestLink i={i} />
        <a href={i.url} target="_blank" rel="noreferrer">
          Report on GitHub
        </a>
        {i.nightly?.url ? (
          <a href={i.nightly.url} target="_blank" rel="noreferrer">
            Nightly, published <Since at={i.nightly.publishedAt} />
          </a>
        ) : null}
      </p>
    </WorkRow>
  );
}

/**
 * The fix PR's How to test steps (the Viewer's PR template), each with what
 * to expect, folded until opened; written by the PR's author, shown as text.
 * When the PR gives none, the steps the Hub drafted at the QA's ask, said to
 * be the Hub's; with none drafted, the way to draft them (`drafting`).
 */
function TestSteps({ i, drafting }: { i: BenchItem; drafting: boolean }) {
  const viewed = useViewAs();
  if (i.drafted)
    return (
      <StepList
        steps={i.drafted.steps}
        summary={`How to test: ${count(i.drafted.steps.length)}, drafted by the Hub from ${
          i.drafted.prNumber ? `PR #${i.drafted.prNumber}` : 'the issue'
        }`}
      />
    );
  // The Hub drafts them on the test page: not under View as, a read-only bench.
  const draft = drafting && !viewed ? <DraftLink n={i.number} /> : null;
  if (!i.fix) return draft ? <p className="muted bench-steps-none">No test steps. {draft}</p> : null;
  const { steps, notApplicable } = i.fix;
  if (notApplicable)
    return (
      <p className="muted bench-steps-none">
        PR #{i.fix.number}, no steps: “{notApplicable}”
      </p>
    );
  if (!steps.length)
    // A PR opened before the How to test rule was never asked for steps: nothing to say of it, but a draft.
    return askedForSteps(i.fix.createdAt) || draft ? (
      <p className="muted bench-steps-none">
        PR #{i.fix.number} gives no test steps: {draft ?? 'follow the issue, or ask its author for a How to test.'}
      </p>
    ) : null;
  return <StepList steps={steps} summary={`How to test: ${count(steps.length)}, from PR #${i.fix.number}`} />;
}

const count = (n: number) => `${n} step${n === 1 ? '' : 's'}`;

function StepList({ steps, summary }: { steps: TestStep[]; summary: string }) {
  return (
    <details className="bench-steps">
      <summary className="fold">{summary}</summary>
      <ol>
        {steps.map((s) => (
          <li key={s.number}>
            <span>{s.step}</span>
            {s.expect ? <span className="bench-expect">Expect: {s.expect}</span> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** To the test page, where the Hub drafts the steps (web/src/TestRun.tsx). */
function DraftLink({ n }: { n: number }) {
  const path = `/qa/test/${n}`;
  return (
    <a className="prose-link" href={path} onClick={follow(path)}>
      have the Hub draft them
    </a>
  );
}

/**
 * The way to the issue's test page (web/src/TestRun.tsx): Start test, or
 * how far the run under way is. Not under View as: that bench is read only.
 */
function TestLink({ i, always = true }: { i: BenchItem; always?: boolean }) {
  const viewed = useViewAs();
  if (viewed || (!always && !i.run)) return null;
  const path = `/qa/test/${i.number}`;
  return (
    <a className="button bench-test-link" href={path} onClick={follow(path)}>
      {i.run ? `Continue test${i.run.total ? ` · ${i.run.done} of ${i.run.total}` : ''}` : 'Start test'}
    </a>
  );
}

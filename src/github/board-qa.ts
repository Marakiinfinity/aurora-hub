// The board's QA field's options: the people a planner may name an issue's
// QA (docs/writes.md, "A planner's QA"), one option per QA named as their
// login. A read, kept a few minutes: the Hub never adds an option, a new QA
// gets theirs on the board by hand first.

import type { GitHubApi } from './client.js';

const OPTIONS = `query ($owner: String!, $title: String!) {
  repositoryOwner(login: $owner) {
    ... on Organization {
      projectsV2(first: 20, query: $title) { nodes { title field(name: "QA") { ... on ProjectV2SingleSelectField { options { name } } } } }
    }
    ... on User {
      projectsV2(first: 20, query: $title) { nodes { title field(name: "QA") { ... on ProjectV2SingleSelectField { options { name } } } } }
    }
  }
}`;

type Answer = {
  repositoryOwner: {
    projectsV2?: { nodes: ({ title: string; field: { options?: { name: string }[] } | null } | null)[] };
  } | null;
};

/** The QA options of board `project` (by title), sorted; empty when the board or its field isn't there. */
export async function readQaOptions(gh: GitHubApi, owner: string, project: string): Promise<string[]> {
  const res = await gh.graphql<Answer>(OPTIONS, { owner, title: project });
  const board = res.repositoryOwner?.projectsV2?.nodes.find(
    (n) => !!n && n.title.toLowerCase() === project.toLowerCase(),
  );
  return (board?.field?.options ?? []).map((o) => o.name).sort((a, b) => a.localeCompare(b));
}

/** `read`, kept `ttlMs`; a failed read is tried again at the next ask, and answers the last options known. */
export function cachedQaOptions(
  read: () => Promise<string[]>,
  ttlMs = 10 * 60_000,
  onError: (err: unknown) => void = () => {},
): () => Promise<string[]> {
  let kept: { at: number; options: string[] } | null = null;
  let reading: Promise<string[]> | null = null;
  return async () => {
    if (kept && Date.now() - kept.at < ttlMs) return kept.options;
    reading ??= read()
      .then((options) => {
        kept = { at: Date.now(), options };
        return options;
      })
      .catch((err) => {
        onError(err);
        return kept?.options ?? [];
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };
}

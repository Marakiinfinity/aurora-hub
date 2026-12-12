// The Hub's only writes to GitHub (docs/writes.md): each kind here, and none
// anywhere else in src/ (test/tooling/github-writes.test.ts). Made with the
// App's installation token; a personal token (no App) gets no writer at all.
// What GitHub answers comes back to the caller, which stores it, so the Hub
// shows the change before the webhook does.

/** The kinds of write, as docs/writes.md lists them. */
export const WRITE_KINDS = [
  'assign',
  'unassign',
  'status',
  'comment',
  'open-issue',
  'reply',
  'close',
  'reopen',
  'review-claim',
  'review-release',
  'qa',
] as const;
export type WriteKind = (typeof WRITE_KINDS)[number];

/** The write switches (`hub.config.yaml`), and the installation permission each needs at `write` (docs/github-app.md). */
const NEEDS: { switch: 'claims' | 'status' | 'ideas' | 'issues'; permission: string; label: string }[] = [
  { switch: 'claims', permission: 'issues', label: 'Issues' },
  { switch: 'ideas', permission: 'issues', label: 'Issues' },
  { switch: 'issues', permission: 'issues', label: 'Issues' },
  { switch: 'status', permission: 'organization_projects', label: "the organisation's Projects" },
  // A planner's QA (the `qa` kind) puts the `qa-assigned` label on with the board's QA field.
  { switch: 'status', permission: 'issues', label: 'Issues' },
];

/**
 * The switches on whose permission the installation doesn't have at
 * `write`, each with the permission's name: their writes are refused, or
 * an assignee silently dropped, until an organisation owner accepts it.
 */
export function missingWritePermissions(
  permissions: Record<string, string>,
  switches: Partial<Record<'claims' | 'status' | 'ideas' | 'issues', boolean>>,
): { switch: string; permission: string }[] {
  return NEEDS.filter((n) => switches[n.switch] && permissions[n.permission] !== 'write').map((n) => ({
    switch: `writes.${n.switch}`,
    permission: `${n.label}: Read and write`,
  }));
}

/** An issue as GitHub's REST API returns it: stored as a webhook's would be. */
// biome-ignore lint/suspicious/noExplicitAny: GitHub's REST JSON
export type RestIssue = Record<string, any>;

/** Why an issue is closed, as the Viewer's "Reply and close" names them. */
export const CLOSE_REASONS = ['completed', 'not_planned', 'duplicate'] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** An issue's item on the board, with what moving its Status needs. */
export interface BoardItem {
  projectId: string;
  itemId: string;
  fieldId: string;
  /** Its Status now, null when it has none. */
  status: string | null;
  /** The Status field's options: name → id. */
  options: Record<string, string>;
  /** The board's QA field: who tests it, an option per QA named as their login; null when the board has none. */
  qa?: { fieldId: string; value: string | null; options: Record<string, string> } | null;
}

export interface GitHubWriter {
  /**
   * Whether `login` may be assigned to issue `number`: write access, an
   * organisation member with read access, or someone who commented on it
   * (GitHub's per-issue check). GitHub drops an assignee it won't take
   * without an error, so the writes ask first.
   */
  canAssign(number: number, login: string): Promise<boolean>;
  /** Adds `login` to the issue's assignees; the issue as GitHub has it now. */
  assign(number: number, login: string): Promise<RestIssue>;
  /** Takes `login` off the issue's assignees; the issue as GitHub has it now. */
  unassign(number: number, login: string): Promise<RestIssue>;
  /**
   * Whether the repository has label `name`: GitHub creates a label it
   * doesn't have when an issue names it, and the Hub never creates one.
   */
  labelExists(name: string): Promise<boolean>;
  /**
   * Opens an approved feature idea's issue with its area labels (existing
   * ones) and the organisation's issue type, null for none; never an
   * assignee, a milestone or a Priority.
   */
  openIssue(issue: { title: string; body: string; labels: string[]; type: string | null }): Promise<RestIssue>;
  /** The issue's item on board `project` (by title), as GitHub has it now; null when it isn't on it. */
  boardItem(number: number, project: string): Promise<BoardItem | null>;
  /** Sets the item's Status to `status`, one of its options. */
  setStatus(item: BoardItem, status: string): Promise<void>;
  /** Sets the item's QA field to `login`'s option (as GitHub spells logins, whatever the case), or clears it (null). */
  setQa(item: BoardItem, login: string | null): Promise<void>;
  /** Puts label `name` on the issue (one the repository has); the issue's labels now. */
  addLabel(number: number, name: string): Promise<string[]>;
  /** Takes label `name` off the issue; the issue's labels now, null when it wasn't on it. */
  removeLabel(number: number, name: string): Promise<string[] | null>;
  /** The URL of the issue's comment holding `marker`, posted since `since`; null when there is none. */
  findComment(number: number, marker: string, since: string): Promise<string | null>;
  /** Posts `body` on the issue as the App, or as `as` with their leave; the comment's URL. */
  comment(number: number, body: string, as?: string | null): Promise<string>;
  /** Closes the issue for `reason`; a duplicate names the issue it repeats. */
  closeIssue(number: number, reason: CloseReason, duplicateOf: number | null): Promise<void>;
  /** Opens a closed issue again. */
  reopenIssue(number: number): Promise<void>;
}

/** The installation's request function, behind the client's rate-limit gate (src/github/client.ts). */
export type WriteRequester = (route: string, options: Record<string, unknown>) => Promise<{ data: unknown }>;

/** The issue's items: on each board, its Status and the field's options. A read. */
const BOARD_ITEM = `query ($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      projectItems(first: 10) {
        nodes {
          id
          project {
            id
            title
            field(name: "Status") {
              ... on ProjectV2SingleSelectField { id options { id name } }
            }
            qaField: field(name: "QA") {
              ... on ProjectV2SingleSelectField { id options { id name } }
            }
          }
          status: fieldValueByName(name: "Status") {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
          qa: fieldValueByName(name: "QA") {
            ... on ProjectV2ItemFieldSingleSelectValue { name }
          }
        }
      }
    }
  }
}`;

/** An item's single-select field: the Status, or the QA field (a planner's QA). */
const SET_OPTION = `mutation ($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(
    input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }
  ) { projectV2Item { id } }
}`;

/** Empties an item's field: the QA field alone, a planner taking the QA off. */
const CLEAR_FIELD = `mutation ($project: ID!, $item: ID!, $field: ID!) {
  clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { projectV2Item { id } }
}`;

/** An issue's id, which the issue mutations take. A read. */
const ISSUE_ID = `query ($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { issue(number: $number) { id } }
}`;

/** Closes an issue, GitHub's duplicate link with it: what the REST API can't say. */
const CLOSE_ISSUE = `mutation ($issue: ID!, $reason: IssueClosedStateReason!, $duplicateOf: ID) {
  closeIssue(input: { issueId: $issue, stateReason: $reason, duplicateIssueId: $duplicateOf }) { issue { id } }
}`;

const REOPEN_ISSUE = `mutation ($issue: ID!) {
  reopenIssue(input: { issueId: $issue }) { issue { id } }
}`;

/** GitHub's GraphQL error types that refuse for good, as the REST status the queue reads. */
const GQL_STATUS: Record<string, number> = { FORBIDDEN: 403, NOT_FOUND: 404, UNPROCESSABLE: 422 };

interface GqlAnswer<T> {
  data?: T;
  errors?: { type?: string; message: string; path?: (string | number)[] }[];
}

/**
 * A request made as `login`, with the user token they let the Hub keep
 * (src/auth/user-grants.ts); null when they gave none, or it ended.
 */
export type PersonRequester = (login: string) => Promise<WriteRequester | null>;

export function createWriter(
  request: WriteRequester,
  owner: string,
  repo: string,
  asPerson: PersonRequester = async () => null,
): GitHubWriter {
  const failure = (e: { type?: string; message: string }) => {
    const status = GQL_STATUS[e.type ?? ''];
    return Object.assign(new Error(e.message), status ? { status } : {});
  };
  /** A GraphQL request, its errors as GitHub answers them (with a 200). */
  const gqlAnswer = async <T>(query: string, variables: Record<string, unknown>) =>
    (await request('POST /graphql', { query, variables })).data as GqlAnswer<T>;
  /** A GraphQL request whose errors fail it. */
  async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await gqlAnswer<T>(query, variables);
    const [first] = res.errors ?? [];
    if (first) throw failure(first);
    return res.data as T;
  }

  /** An issue's node id; a 404 when the repository has none by that number. */
  async function issueId(number: number): Promise<string> {
    type Answer = { repository: { issue: { id: string } | null } | null };
    const id = (await gql<Answer>(ISSUE_ID, { owner, repo, number })).repository?.issue?.id;
    if (!id) throw Object.assign(new Error(`no issue #${number}`), { status: 404 });
    return id;
  }

  return {
    async closeIssue(number, reason, duplicateOf) {
      await gql(CLOSE_ISSUE, {
        issue: await issueId(number),
        reason: reason.toUpperCase(),
        duplicateOf: reason === 'duplicate' && duplicateOf !== null ? await issueId(duplicateOf) : null,
      });
    },
    async reopenIssue(number) {
      await gql(REOPEN_ISSUE, { issue: await issueId(number) });
    },
    async canAssign(number, login) {
      try {
        await request('GET /repos/{owner}/{repo}/issues/{issue_number}/assignees/{assignee}', {
          owner,
          repo,
          issue_number: number,
          assignee: login,
        });
        return true;
      } catch (err) {
        if ((err as { status?: number }).status === 404) return false;
        throw err;
      }
    },
    async assign(number, login) {
      const res = await request('POST /repos/{owner}/{repo}/issues/{issue_number}/assignees', {
        owner,
        repo,
        issue_number: number,
        assignees: [login],
      });
      return res.data as RestIssue;
    },
    async unassign(number, login) {
      const res = await request('DELETE /repos/{owner}/{repo}/issues/{issue_number}/assignees', {
        owner,
        repo,
        issue_number: number,
        assignees: [login],
      });
      return res.data as RestIssue;
    },
    async labelExists(name) {
      try {
        await request('GET /repos/{owner}/{repo}/labels/{name}', { owner, repo, name });
        return true;
      } catch (err) {
        if ((err as { status?: number }).status === 404) return false;
        throw err;
      }
    },
    async openIssue({ title, body, labels, type }) {
      const res = await request('POST /repos/{owner}/{repo}/issues', {
        owner,
        repo,
        title,
        body,
        labels,
        ...(type ? { type } : {}),
      });
      return res.data as RestIssue;
    },
    async boardItem(number, project) {
      type Field = { id: string; options: { id: string; name: string }[] } | null;
      type Item = {
        id: string;
        project: { id: string; title: string; field: Field; qaField?: Field };
        status: { name: string } | null;
        qa?: { name: string } | null;
      };
      type Answer = { repository: { issue: { projectItems: { nodes: (Item | null)[] } } | null } | null };
      const res = await gqlAnswer<Answer>(BOARD_ITEM, { owner, repo, number });
      // Another board the App can't read (someone's own) errs on its item alone: the configured one may
      // still be there. Only when it isn't does an error fail the read.
      const item = res.data?.repository?.issue?.projectItems.nodes.find(
        (n) => !!n && n.project.title.toLowerCase() === project.toLowerCase(),
      );
      const [first] = res.errors ?? [];
      if (!item && first) throw failure(first);
      if (!item?.project.field) return null;
      return {
        projectId: item.project.id,
        itemId: item.id,
        fieldId: item.project.field.id,
        status: item.status?.name ?? null,
        options: Object.fromEntries(item.project.field.options.map((o) => [o.name, o.id])),
        // A single-select QA field only: another kind of field by that name is no option to pick.
        qa: item.project.qaField?.id
          ? {
              fieldId: item.project.qaField.id,
              value: item.qa?.name ?? null,
              options: Object.fromEntries(item.project.qaField.options.map((o) => [o.name, o.id])),
            }
          : null,
      };
    },
    async setStatus(item, status) {
      const option = item.options[status];
      if (!option) throw Object.assign(new Error(`the board has no Status "${status}"`), { status: 422 });
      await gql(SET_OPTION, { project: item.projectId, item: item.itemId, field: item.fieldId, option });
    },
    async setQa(item, login) {
      if (!item.qa) throw Object.assign(new Error('the board has no QA field'), { status: 422 });
      const vars = { project: item.projectId, item: item.itemId, field: item.qa.fieldId };
      if (login === null) {
        await gql(CLEAR_FIELD, vars);
        return;
      }
      const option = Object.entries(item.qa.options).find(([name]) => name.toLowerCase() === login.toLowerCase())?.[1];
      if (!option) throw Object.assign(new Error(`the board's QA field has no option for ${login}`), { status: 422 });
      await gql(SET_OPTION, { ...vars, option });
    },
    async addLabel(number, name) {
      const res = await request('POST /repos/{owner}/{repo}/issues/{issue_number}/labels', {
        owner,
        repo,
        issue_number: number,
        labels: [name],
      });
      return (res.data as { name: string }[]).map((l) => l.name);
    },
    async removeLabel(number, name) {
      try {
        const res = await request('DELETE /repos/{owner}/{repo}/issues/{issue_number}/labels/{name}', {
          owner,
          repo,
          issue_number: number,
          name,
        });
        return (res.data as { name: string }[]).map((l) => l.name);
      } catch (err) {
        // Not on it (taken off by hand, or by an earlier try): nothing to take off.
        if ((err as { status?: number }).status === 404) return null;
        throw err;
      }
    },
    async findComment(number, marker, since) {
      const res = await request('GET /repos/{owner}/{repo}/issues/{issue_number}/comments', {
        owner,
        repo,
        issue_number: number,
        since,
        per_page: 100,
      });
      const found = (res.data as { body?: string; html_url: string }[]).find((c) => c.body?.includes(marker));
      return found?.html_url ?? null;
    },
    async comment(number, body, as = null) {
      // As the person, with their own leave; refused for good without it (403: the write fails, said in the history).
      const send = as ? await asPerson(as) : request;
      if (!send)
        throw Object.assign(new Error(`${as} doesn't let the Hub comment as them (Settings)`), { status: 403 });
      const res = await send('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
        owner,
        repo,
        issue_number: number,
        body,
      });
      return (res.data as { html_url: string }).html_url;
    },
  };
}

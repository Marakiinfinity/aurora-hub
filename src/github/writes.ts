// The Hub's only writes to GitHub (docs/writes.md): each kind here, and none
// anywhere else in src/ (test/tooling/github-writes.test.ts). Made with the
// App's installation token; a personal token (no App) gets no writer at all.
// What GitHub answers comes back to the caller, which stores it, so the Hub
// shows the change before the webhook does.

/** The kinds of write, as docs/writes.md lists them. */
export const WRITE_KINDS = ['assign', 'unassign', 'open-issue'] as const;
export type WriteKind = (typeof WRITE_KINDS)[number];

/** An issue as GitHub's REST API returns it: stored as a webhook's would be. */
// biome-ignore lint/suspicious/noExplicitAny: GitHub's REST JSON
export type RestIssue = Record<string, any>;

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
}

/** The installation's request function, behind the client's rate-limit gate (src/github/client.ts). */
export type WriteRequester = (route: string, options: Record<string, unknown>) => Promise<{ data: unknown }>;

export function createWriter(request: WriteRequester, owner: string, repo: string): GitHubWriter {
  return {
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
  };
}

// The MCP server's prompts: ready-made asks an agent shows as commands
// (`/mcp__aurora-hub__start` in Claude Code). Each carries the Hub's data, read
// when it is asked for with the caller's own credentials, so the agent has
// it in one step (the owner's choice) and reads only what the caller may
// see. The words around the data say what to do with it; acting on GitHub
// stays the person's.

import type { Similar } from '../ideas/store.js';
import type { AgentToday } from '../widgets/agent-today.js';
import { agentTodayMarkdown } from '../widgets/agent-today.js';
import type { ContributeModel } from '../widgets/contribute.js';
import type { IdeasAnswer } from './ideas.js';
import { contributeMarkdown, prMarkdown, similarMarkdown } from './mcp-text.js';
import type { PrDetail } from './pr-detail.js';

/** Reads the API as the caller: its JSON, or the error to give back. */
export type Read = (url: string) => Promise<{ data: unknown } | Failed>;
/** What went wrong, and the API's status when it said so. */
export interface Failed {
  error: string;
  status?: number;
}

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface Prompt {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  /** The prompt's text, or an error to answer with. */
  text: (args: Record<string, string>, read: Read) => Promise<string | Failed>;
}

/** The rules a feature idea is written to: those of `propose_idea`, as the repository wants an issue. */
export const IDEA_RULES =
  'in English; a title saying what the feature is; a description saying why it helps and how it could work ' +
  '(Markdown); other viewers named by their names (Firestorm, the Second Life viewer); no AI assistant named, ' +
  'and nothing saying it was written by one; no one mentioned with @.';

/** Several reads at once: their data in order, or the first error. */
async function all(read: Read, urls: string[]): Promise<unknown[] | Failed> {
  const got = await Promise.all(urls.map(read));
  const failed = got.find((g): g is Failed => 'error' in g);
  return failed ?? got.map((g) => (g as { data: unknown }).data);
}

const positive = (v: string | undefined) => {
  const n = v && /^#?\d{1,9}$/.test(v.trim()) ? Number(v.trim().replace('#', '')) : 0;
  return n > 0 ? n : null;
};

export const PROMPTS: Prompt[] = [
  {
    name: 'start',
    title: 'Start a work session',
    description:
      'Your Today (what to do now, what is next), your claimed issues and your open PRs with whose move each is: ' +
      'the agent says what to do first.',
    arguments: [],
    async text(_args, read) {
      const got = await all(read, ['/api/v1/today?format=json', '/api/contribute']);
      if ('error' in got) return got;
      const [today, contribute] = got as [AgentToday, ContributeModel];
      return [
        `I'm starting a work session on the project. Below are my Today from the Aurora Hub and my contributions. ` +
          'In a few lines, tell me what to do first and why (Act now before Up next; something waiting on me before my ' +
          'own work), then what comes after. Name each item by its number. Offer the next step; take no step on GitHub ' +
          'for me.',
        agentTodayMarkdown(today),
        contributeMarkdown(contribute, today.login),
      ].join('\n\n---\n\n');
    },
  },
  {
    name: 'next',
    title: 'What to take next',
    description:
      'The issues offered to you, best first, and your Up next: the agent proposes one to take, and you decide.',
    arguments: [],
    async text(_args, read) {
      const got = await all(read, ['/api/v1/today?format=json&stage=next', '/api/contribute']);
      if ('error' in got) return got;
      const [today, contribute] = got as [AgentToday, ContributeModel];
      return [
        'I want to take something new. Below are the issues offered to me (best first) and my Up next from the Aurora ' +
          'Hub. Propose the one I should take, in a sentence or two on why, and what it would need from me; name one ' +
          'or two others in case. Taking it is mine: I claim it on the Hub’s Contribute page. Claim, comment or ' +
          'assign nothing for me.',
        contributeMarkdown(contribute, today.login),
        agentTodayMarkdown(today),
      ].join('\n\n---\n\n');
    },
  },
  {
    name: 'pr',
    title: 'Where a pull request stands',
    description: 'One pull request: its checks, review, what its description misses, and its next step.',
    arguments: [{ name: 'number', description: 'The pull request number', required: true }],
    async text(args, read) {
      const n = positive(args.number);
      if (n === null) return { error: 'number is a pull request number' };
      const got = await read(`/api/prs/${n}`);
      if ('error' in got) return got;
      return [
        `Where does PR #${n} stand? From the Aurora Hub's data below, say in a few lines what holds it (a failing ` +
          'check, a review, its description, a conflict, the merge queue), whose move it is (its author, a reviewer, a ' +
          'maintainer), and the next step. If something is to fix, say what and where. Take no step on GitHub for me.',
        prMarkdown(got.data as PrDetail, n),
      ].join('\n\n---\n\n');
    },
  },
  {
    name: 'idea',
    title: 'Draft a feature idea',
    description:
      'A feature idea for the team to vote on, written the repository’s way: the agent checks what looks like it ' +
      'first, shows you the draft, and proposes it only once you agree.',
    // One argument: Claude Code splits what follows the command on spaces, so a second would take half a title.
    arguments: [
      { name: 'title', description: 'What the feature is, in a few words (or tell the agent after)', required: false },
    ],
    async text(args, read) {
      const title = args.title?.trim().slice(0, 200);
      const steps =
        'First compare it with the open issues and ideas that look like it: if one already covers it, tell me which ' +
        'and stop. Otherwise draft it: a title, a description and one or more areas among AREAS. Write it ' +
        `${IDEA_RULES} Show me the draft, and call the propose_idea tool only once I agree with it.`;
      if (!title) {
        const got = await read('/api/ideas');
        if ('error' in got) return got;
        const areas = (got.data as IdeasAnswer).areas;
        return (
          'I’d like to propose a feature idea to the team. Ask me what it is and why it helps, then check what ' +
          `looks like it with the similar_ideas tool. ${steps.replace('AREAS', areaList(areas))}`
        );
      }
      const got = await all(read, [`/api/ideas/similar?${new URLSearchParams({ q: title })}`, '/api/ideas']);
      if ('error' in got) return got;
      const [similar, ideas] = got as [Similar, IdeasAnswer];
      return [
        `I’d like to propose a feature idea to the team: “${title}”. If that looks cut short, ask me for the rest, ` +
          `and check what looks like the whole with the similar_ideas tool. ${steps
            .replace('that look like it', 'below')
            .replace('AREAS', areaList(ideas.areas))}`,
        similarMarkdown(similar, title),
      ].join('\n\n---\n\n');
    },
  },
];

/** The prompts as `prompts/list` gives them. */
const areaList = (areas: string[]) => areas.map((a) => `\`${a}\``).join(', ') || '(none set: ask me)';

export const promptList = () =>
  PROMPTS.map(({ name, title, description, arguments: a }) => ({ name, title, description, arguments: a }));

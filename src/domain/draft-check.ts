// What a comment written from the Hub may not say (#101, PR 6): the repository
// rules a comment on an issue follows (AGENTS.md rule 6, the Viewer's "Reply
// and close") forbid naming an AI assistant or saying the work was
// AI-assisted. The page shows what it finds as the person types, and the
// server refuses a comment that still has it: posting waits until it is
// taken out (the owner's choice). Pure: the web app reads the same rules.

/** One thing to take out, with the words that showed it. */
export interface DraftProblem {
  /** The words found, as written. */
  found: string;
  why: string;
}

const RULES: { pattern: RegExp; why: string }[] = [
  {
    // An assistant or its maker, by name. "Codex", "Cursor" and "Gemini" are left out: words of
    // their own too often (a codex, the mouse cursor), and named with "AI" the next rule finds them.
    pattern: /\b(claude|chatgpt|gpt-?\d[\w.-]*|copilot|anthropic|openai)\b/gi,
    why: 'names an AI assistant',
  },
  {
    pattern: /\b(ai|llm)[- ](assisted|generated|written|made|powered)\b/gi,
    why: 'says the work was AI-assisted',
  },
  {
    pattern: /\b(an? )?(ai|llm|language model) (assistant|agent|model|tool)\b/gi,
    why: 'names an AI assistant',
  },
  {
    pattern: /\b(generated|written|made|assisted|created|drafted) (with|by|using) (an? )?(ai|llm)\b/gi,
    why: 'says the work was AI-assisted',
  },
  {
    pattern: /\bwith the help of (an? )?(ai|llm)\b/gi,
    why: 'says the work was AI-assisted',
  },
  {
    // A trailer naming whoever else wrote it: assistants sign this way.
    // Spaces and tabs only before it: `\s` would cross blank lines, slow on a long one.
    pattern: /^[ \t]*co-authored-by:.*$/gim,
    why: 'a Co-Authored-By line',
  },
];

/** What `text` says that a comment from the Hub may not: empty when it may be posted. */
export function draftProblems(text: string): DraftProblem[] {
  const out: DraftProblem[] = [];
  for (const { pattern, why } of RULES)
    for (const m of text.matchAll(pattern)) {
      const found = m[0].trim();
      if (!out.some((p) => p.found.toLowerCase() === found.toLowerCase())) out.push({ found, why });
    }
  return out;
}

/** The longest comment the Hub sends: GitHub takes 65,536 characters, the marker needs a few. */
export const MAX_COMMENT = 60_000;

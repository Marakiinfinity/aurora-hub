ALTER TABLE "pull_requests" ADD COLUMN "refs_issues" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- The issues each stored description refers to on a `Refs #<n>` line (src/domain/issue-refs.ts),
-- outside its HTML comments: the first #<n> of each such line, at most nine digits (an integer). The reconcile (every 10 minutes) reads the open PRs
-- again with the full rule (lists, owner/name#<n> and issue URLs).
UPDATE "pull_requests" AS p
SET "refs_issues" = r.refs
FROM (
  SELECT q."repo_id", q."number", jsonb_agg(DISTINCT m[1]::integer) AS refs
  FROM "pull_requests" AS q,
    regexp_matches(regexp_replace(q."body", '<!--.*?-->', '', 'g'), '^[[:blank:]]*refs?[[:blank:]]*:?[[:blank:]]+#([0-9]{1,9})(?![[:alnum:]_/])', 'gin') AS m
  WHERE q."body" IS NOT NULL
  GROUP BY q."repo_id", q."number"
) AS r
WHERE p."repo_id" = r."repo_id" AND p."number" = r."number";

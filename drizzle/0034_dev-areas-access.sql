-- Devs see their own work and their areas', maintainers everything (docs/access.md).
-- Only a dev rule still as the Hub seeded it changes: one a planner set stays theirs.
INSERT INTO "access_log" ("by", "text")
  SELECT 'hub', 'set the dev role''s rule: PRs their own, areas and Focus, issues their own and areas, QA none'
  FROM "access_rules"
  WHERE "scope" = 'role:dev'
    AND "rule" = '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}'::jsonb;--> statement-breakpoint
UPDATE "access_rules"
  SET "rule" = '{"prs":{"level":"focus","labels":[]},"issues":{"level":"areas","labels":[]},"qa":"none"}'::jsonb,
      "set_by" = 'hub', "set_at" = now()
  WHERE "scope" = 'role:dev'
    AND "rule" = '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}'::jsonb;--> statement-breakpoint
-- A maintainer merges anyone's PR: every PR and issue, unless a planner gave the role a rule already.
INSERT INTO "access_log" ("by", "text")
  SELECT 'hub', 'set the maintainer role''s rule: PRs all, issues all, QA none'
  WHERE NOT EXISTS (SELECT 1 FROM "access_rules" WHERE "scope" = 'role:maintainer');--> statement-breakpoint
INSERT INTO "access_rules" ("scope", "rule", "set_by") VALUES
  ('role:maintainer', '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}'::jsonb, 'hub')
  ON CONFLICT ("scope") DO NOTHING;

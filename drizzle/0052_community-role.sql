-- Community managers (#146) read every PR and issue to tell the users what is coming; they have no QA work.
-- A rule a planner set for the role already stays theirs.
INSERT INTO "access_log" ("by", "text")
  SELECT 'hub', 'set the community role''s rule: PRs all, issues all, QA none'
  WHERE NOT EXISTS (SELECT 1 FROM "access_rules" WHERE "scope" = 'role:community');--> statement-breakpoint
INSERT INTO "access_rules" ("scope", "rule", "set_by") VALUES
  ('role:community', '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}'::jsonb, 'hub')
  ON CONFLICT ("scope") DO NOTHING;

CREATE TABLE "sign_in_people" (
	"github_id" bigint PRIMARY KEY NOT NULL,
	"login" text NOT NULL,
	"role" text NOT NULL,
	"added_by" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The people the planners list are mostly contributors: their own PRs and
-- issues (and, later, the issues offered to them), no QA work. Not over a
-- rule a planner already gave the role.
WITH "added" AS (
  INSERT INTO "access_rules" ("scope", "rule", "set_by") VALUES
    ('role:contributor', '{"prs":{"level":"mine","labels":[]},"issues":{"level":"mine","labels":[]},"qa":"none"}'::jsonb, 'hub')
  ON CONFLICT ("scope") DO NOTHING
  RETURNING "scope"
)
INSERT INTO "access_log" ("by", "text")
SELECT 'hub', 'set the contributor role''s rule: PRs their own, issues their own, QA none' FROM "added";

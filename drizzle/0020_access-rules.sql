CREATE TABLE "access_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by" text NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_rules" (
	"scope" text PRIMARY KEY NOT NULL,
	"rule" jsonb NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "roles" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "access_log_at_idx" ON "access_log" USING btree ("at");--> statement-breakpoint
-- Everyone who signed in so far did through the one sign-in team, which the
-- older `signIn.team` form makes the `dev` role: their roles until the
-- hourly recheck reads them from the teams.
UPDATE "users" SET "roles" = '["dev"]'::jsonb;--> statement-breakpoint
-- The devs keep seeing the PRs and issues; QA work is the QAs' and the planners'.
INSERT INTO "access_rules" ("scope", "rule", "set_by") VALUES
  ('role:dev', '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}'::jsonb, 'hub');--> statement-breakpoint
INSERT INTO "access_log" ("by", "text") VALUES ('hub', 'set the dev role''s rule: PRs all, issues all, QA none');

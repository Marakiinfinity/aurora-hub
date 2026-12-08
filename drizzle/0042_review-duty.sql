CREATE TABLE "review_log" (
	"comment_id" bigint PRIMARY KEY NOT NULL,
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"author_login" text NOT NULL,
	"posted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reviewers" ADD COLUMN "duty" text;--> statement-breakpoint
ALTER TABLE "reviewers" ADD COLUMN "duty_count" integer;--> statement-breakpoint
CREATE INDEX "review_log_posted_idx" ON "review_log" USING btree ("repo_id","posted_at");--> statement-breakpoint
INSERT INTO "review_log" ("comment_id", "repo_id", "pr_number", "author_login", "posted_at") SELECT "id", "repo_id", "pr_number", "author_login", "created_at" FROM "pr_comments" WHERE "author_login" IS NOT NULL AND "body" ~ '^\s*## (Review|Maintainer review|Changes requested)' ON CONFLICT DO NOTHING;

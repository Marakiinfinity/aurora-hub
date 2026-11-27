ALTER TABLE "issues" ADD COLUMN "status_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "qa_commented_at" timestamp with time zone;--> statement-breakpoint
-- Every QA issue read again once, with when its Status changed and its comments (Today's To test).
DELETE FROM "sync_meta" WHERE "key" = 'qa-issues';
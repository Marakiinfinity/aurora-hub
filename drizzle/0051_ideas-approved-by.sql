ALTER TABLE "feature_ideas" ADD COLUMN "approved_by" text;--> statement-breakpoint
-- Votes no longer approve an idea (a planner does): the planners' threshold goes.
DELETE FROM "sync_meta" WHERE "key" = 'ideas-threshold';

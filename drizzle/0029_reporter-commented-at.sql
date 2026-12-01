ALTER TABLE "issues" ADD COLUMN "reporter_commented_at" timestamp with time zone;--> statement-breakpoint
-- Every open issue waiting for its reporter read again once, by node id, with its Status changes and comments.
UPDATE "issues" SET "refresh_requested_at" = now() WHERE "state" = 'open' AND "board_status" = 'Waiting for user response';

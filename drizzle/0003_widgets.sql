ALTER TABLE "pull_requests" ADD COLUMN "author_association" text;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "awaiting_approval" jsonb DEFAULT '[]'::jsonb NOT NULL;
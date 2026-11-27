ALTER TABLE "issues" ADD COLUMN "status_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "qa_commented_at" timestamp with time zone;
ALTER TABLE "qa_runs" ADD COLUMN "comment_id" bigint;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "withdrawn_at" timestamp with time zone;
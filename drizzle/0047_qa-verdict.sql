ALTER TABLE "qa_runs" ADD COLUMN "comment_id" bigint;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "comment_url" text;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "comment_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "withdrawn_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "qa_runs_comment_idx" ON "qa_runs" USING btree ("comment_id");
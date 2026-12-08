ALTER TABLE "github_writes" ADD COLUMN "follows" integer;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "verdict" text;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "report_write" integer;
ALTER TABLE "qa_runs" ADD COLUMN "closing" text;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "closing_by" text;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "closing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "closing_write" integer;
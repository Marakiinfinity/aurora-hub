CREATE TABLE "github_writes" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"number" integer NOT NULL,
	"login" text NOT NULL,
	"asked_by" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "issue_claims" ADD COLUMN "github" text;--> statement-breakpoint
CREATE INDEX "github_writes_queue_idx" ON "github_writes" USING btree ("state","next_at");--> statement-breakpoint
CREATE INDEX "github_writes_created_idx" ON "github_writes" USING btree ("created_at");
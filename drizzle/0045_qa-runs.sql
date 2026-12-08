CREATE TABLE "qa_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"issue_number" integer NOT NULL,
	"login" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"pr_number" integer,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outcomes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"build" text DEFAULT '' NOT NULL,
	"environment" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "qa_runs_issue_idx" ON "qa_runs" USING btree ("issue_number");--> statement-breakpoint
CREATE UNIQUE INDEX "qa_runs_open_idx" ON "qa_runs" USING btree ("issue_number","login") WHERE "qa_runs"."state" = 'open';
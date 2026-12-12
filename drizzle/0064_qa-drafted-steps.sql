CREATE TABLE "qa_drafted_steps" (
	"issue_number" integer PRIMARY KEY NOT NULL,
	"pr_number" integer,
	"steps" jsonb NOT NULL,
	"by" text NOT NULL,
	"hint" text,
	"model" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "qa_runs" ADD COLUMN "steps_drafted" boolean DEFAULT false NOT NULL;
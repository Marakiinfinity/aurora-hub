CREATE TABLE "runner_jobs" (
	"id" bigint PRIMARY KEY NOT NULL,
	"repo_id" bigint NOT NULL,
	"run_id" bigint,
	"name" text NOT NULL,
	"workflow" text,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"runner_name" text,
	"status" text NOT NULL,
	"conclusion" text,
	"url" text,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "runner_jobs_status_idx" ON "runner_jobs" USING btree ("repo_id","status");
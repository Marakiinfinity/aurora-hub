CREATE TABLE "collisions_seen" (
	"login" text NOT NULL,
	"key" text NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paths" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"path_count" integer DEFAULT 0 NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collisions_seen_login_key_pk" PRIMARY KEY("login","key")
);
--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "paths" jsonb;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "files" jsonb;
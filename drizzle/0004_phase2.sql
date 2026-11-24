CREATE TABLE "milestones" (
	"repo_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"url" text,
	"due_on" timestamp with time zone,
	"open_issues" integer DEFAULT 0 NOT NULL,
	"closed_issues" integer DEFAULT 0 NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "milestones_repo_id_number_pk" PRIMARY KEY("repo_id","number")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"key" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"id" bigint PRIMARY KEY NOT NULL,
	"repo_id" bigint NOT NULL,
	"tag" text NOT NULL,
	"name" text,
	"prerelease" boolean DEFAULT false NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"url" text,
	"published_at" timestamp with time zone,
	"assets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" bigint PRIMARY KEY NOT NULL,
	"repo_id" bigint NOT NULL,
	"name" text,
	"event" text NOT NULL,
	"status" text,
	"conclusion" text,
	"head_sha" text,
	"head_branch" text,
	"url" text,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "node_id" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "board_status" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "board_added_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "refresh_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "head_sha" text;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "head_committed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "head_message" text;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "head_refresh_requested_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "releases_published_idx" ON "releases" USING btree ("repo_id","published_at");--> statement-breakpoint
CREATE INDEX "workflow_runs_event_idx" ON "workflow_runs" USING btree ("repo_id","event","created_at");--> statement-breakpoint
CREATE INDEX "issues_node_idx" ON "issues" USING btree ("node_id");
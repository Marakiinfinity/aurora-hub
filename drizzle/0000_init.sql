CREATE TABLE "check_rollups" (
	"repo_id" bigint NOT NULL,
	"sha" text NOT NULL,
	"state" text,
	"contexts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text DEFAULT 'webhook' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "check_rollups_repo_id_sha_pk" PRIMARY KEY("repo_id","sha")
);
--> statement-breakpoint
CREATE TABLE "merge_queue_entries" (
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"position" integer,
	"state" text,
	"enqueued_at" timestamp with time zone,
	CONSTRAINT "merge_queue_entries_repo_id_pr_number_pk" PRIMARY KEY("repo_id","pr_number")
);
--> statement-breakpoint
CREATE TABLE "pr_comments" (
	"id" bigint PRIMARY KEY NOT NULL,
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"author_login" text,
	"body" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pr_commits" (
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"sha" text NOT NULL,
	"committed_at" timestamp with time zone NOT NULL,
	"parent_count" integer NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "pr_commits_repo_id_pr_number_sha_pk" PRIMARY KEY("repo_id","pr_number","sha")
);
--> statement-breakpoint
CREATE TABLE "pr_state" (
	"repo_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"state" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pr_state_repo_id_pr_number_pk" PRIMARY KEY("repo_id","pr_number")
);
--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"repo_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"github_id" bigint,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"author_login" text,
	"author_type" text,
	"state" text NOT NULL,
	"is_draft" boolean DEFAULT false NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"head_sha" text,
	"head_ref" text,
	"head_repo_full_name" text,
	"base_ref" text,
	"auto_merge" boolean DEFAULT false NOT NULL,
	"review_decision" text,
	"additions" integer,
	"deletions" integer,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"merged_at" timestamp with time zone,
	"refresh_requested_at" timestamp with time zone,
	"refreshed_at" timestamp with time zone,
	CONSTRAINT "pull_requests_repo_id_number_pk" PRIMARY KEY("repo_id","number")
);
--> statement-breakpoint
CREATE TABLE "repos" (
	"id" bigint PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"payload" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "pr_comments_pr_idx" ON "pr_comments" USING btree ("repo_id","pr_number","created_at");--> statement-breakpoint
CREATE INDEX "pull_requests_head_sha_idx" ON "pull_requests" USING btree ("head_sha");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_status_idx" ON "webhook_deliveries" USING btree ("status","received_at");
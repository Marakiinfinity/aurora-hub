CREATE TABLE "issues" (
	"repo_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"github_id" bigint,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"author_login" text,
	"author_type" text,
	"assignees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"milestone_number" integer,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "issues_repo_id_number_pk" PRIMARY KEY("repo_id","number")
);
--> statement-breakpoint
CREATE TABLE "sync_meta" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "head_committed_at" timestamp with time zone;
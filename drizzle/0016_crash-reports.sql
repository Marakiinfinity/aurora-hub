CREATE TABLE "crash_reports" (
	"repo_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"state_reason" text,
	"triaged" boolean DEFAULT false NOT NULL,
	"signature" text,
	"version" text,
	"kind" text,
	"os" text,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "crash_reports_repo_id_number_pk" PRIMARY KEY("repo_id","number")
);

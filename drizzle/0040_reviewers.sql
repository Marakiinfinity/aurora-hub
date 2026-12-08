CREATE TABLE "reviewers" (
	"login" text PRIMARY KEY NOT NULL,
	"contributors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);

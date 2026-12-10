CREATE TABLE "showcase_drafts" (
	"pr_number" integer PRIMARY KEY NOT NULL,
	"input_hash" text NOT NULL,
	"state" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"blurb" text DEFAULT '' NOT NULL,
	"model" text NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);

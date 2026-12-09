CREATE TABLE "drafts" (
	"id" serial PRIMARY KEY NOT NULL,
	"login" text NOT NULL,
	"issue_number" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"reason" text,
	"duplicate_of" integer,
	"verdict" text,
	"via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_person_issue_idx" ON "drafts" USING btree ("login","issue_number");
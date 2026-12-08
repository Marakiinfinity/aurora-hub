CREATE TABLE "highlights" (
	"number" integer PRIMARY KEY NOT NULL,
	"note" text,
	"for" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);

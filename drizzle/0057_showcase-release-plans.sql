CREATE TABLE "showcase_release_plans" (
	"release" text PRIMARY KEY NOT NULL,
	"suggestion" jsonb,
	"suggested_by" text,
	"suggested_at" timestamp with time zone,
	"accepted" jsonb,
	"accepted_by" text,
	"accepted_at" timestamp with time zone
);

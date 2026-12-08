CREATE TABLE "person_profiles" (
	"login" text PRIMARY KEY NOT NULL,
	"nickname" text,
	"custom_role_text" text,
	"custom_role_icon" text,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "user_grants" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"access" text NOT NULL,
	"access_expires_at" timestamp with time zone,
	"refresh" text,
	"refresh_expires_at" timestamp with time zone,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "github_writes" ADD COLUMN "as_login" text;--> statement-breakpoint
ALTER TABLE "user_grants" ADD CONSTRAINT "user_grants_user_id_users_github_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("github_id") ON DELETE cascade ON UPDATE no action;
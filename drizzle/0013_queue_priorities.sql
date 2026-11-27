CREATE TABLE "queue_choices" (
	"scope" text PRIMARY KEY NOT NULL,
	"profile_id" integer NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "queue_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by" text NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "queue_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queue_profiles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "queue_choices" ADD CONSTRAINT "queue_choices_profile_id_queue_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."queue_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "queue_log_at_idx" ON "queue_log" USING btree ("at");
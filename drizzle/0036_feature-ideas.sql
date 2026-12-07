CREATE TABLE "feature_ideas" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"author" text NOT NULL,
	"areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"via" text DEFAULT 'page' NOT NULL,
	"state" text DEFAULT 'voting' NOT NULL,
	"approved_at" timestamp with time zone,
	"issue_number" integer,
	"declined_by" text,
	"decline_reason" text
);
--> statement-breakpoint
CREATE TABLE "idea_votes" (
	"idea_id" integer NOT NULL,
	"login" text NOT NULL,
	"value" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idea_votes_idea_id_login_pk" PRIMARY KEY("idea_id","login")
);
--> statement-breakpoint
ALTER TABLE "github_writes" ALTER COLUMN "number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "github_writes" ADD COLUMN "idea_id" integer;--> statement-breakpoint
ALTER TABLE "idea_votes" ADD CONSTRAINT "idea_votes_idea_id_feature_ideas_id_fk" FOREIGN KEY ("idea_id") REFERENCES "public"."feature_ideas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feature_ideas_state_idx" ON "feature_ideas" USING btree ("state");
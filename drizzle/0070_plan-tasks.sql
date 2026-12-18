CREATE TABLE "plan_tasks" (
	"id" integer PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"text" text NOT NULL,
	"state" text NOT NULL,
	"column" text NOT NULL,
	"section" text NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"priority" text,
	"initiative" text,
	"parent_id" integer,
	"depth" integer NOT NULL,
	"rank" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "plan_tasks_section_idx" ON "plan_tasks" USING btree ("section","rank");
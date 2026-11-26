CREATE TABLE "task_lines" (
	"repo_id" bigint NOT NULL,
	"line" integer NOT NULL,
	"section" text NOT NULL,
	"marker" text NOT NULL,
	"depth" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "task_lines_repo_id_line_pk" PRIMARY KEY("repo_id","line")
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "issue_type" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "priority" text;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "priority_rank" integer;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "parent_number" integer;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "sub_total" integer;--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "sub_done" integer;
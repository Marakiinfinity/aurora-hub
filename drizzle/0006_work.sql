CREATE TABLE "agent_reporters" (
	"user_id" bigint NOT NULL,
	"machine" text NOT NULL,
	"version" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_reporters_user_id_machine_pk" PRIMARY KEY("user_id","machine")
);
--> statement-breakpoint
CREATE TABLE "agent_tasks" (
	"user_id" bigint NOT NULL,
	"machine" text NOT NULL,
	"name" text NOT NULL,
	"branch" text,
	"last_commit_at" timestamp with time zone,
	"last_commit" text,
	"last_change_at" timestamp with time zone,
	"agent_at" timestamp with time zone,
	"changed_files" integer,
	"ahead" integer,
	"first_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_tasks_user_id_machine_name_pk" PRIMARY KEY("user_id","machine","name")
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "scope" text DEFAULT 'read' NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "closes_issues" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_reporters" ADD CONSTRAINT "agent_reporters_user_id_users_github_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("github_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_user_id_machine_agent_reporters_user_id_machine_fk" FOREIGN KEY ("user_id","machine") REFERENCES "public"."agent_reporters"("user_id","machine") ON DELETE cascade ON UPDATE no action;
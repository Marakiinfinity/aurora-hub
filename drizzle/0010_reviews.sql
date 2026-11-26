ALTER TABLE "agent_tasks" ADD COLUMN "head" text;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "parents" jsonb DEFAULT '[]'::jsonb NOT NULL;
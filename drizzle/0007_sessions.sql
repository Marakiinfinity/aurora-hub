ALTER TABLE "agent_reporters" ADD COLUMN "sessions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "sessions" jsonb DEFAULT '[]'::jsonb NOT NULL;
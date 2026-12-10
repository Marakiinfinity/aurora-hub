ALTER TABLE "agent_reporters" ADD COLUMN "hook" text;--> statement-breakpoint
ALTER TABLE "agent_reporters" ADD COLUMN "rules_behind" jsonb;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "upstream" text;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "unpushed" integer;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD COLUMN "rules_behind" jsonb;
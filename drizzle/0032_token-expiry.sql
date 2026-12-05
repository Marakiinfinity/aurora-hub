ALTER TABLE "api_tokens" ADD COLUMN "last_route" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "expires_at" timestamp with time zone;
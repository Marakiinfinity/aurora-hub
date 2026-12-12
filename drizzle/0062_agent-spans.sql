CREATE TABLE "agent_spans" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"machine" text NOT NULL,
	"state" text NOT NULL,
	"places" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"until_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_spans" ADD CONSTRAINT "agent_spans_user_id_users_github_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("github_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_spans_pc_idx" ON "agent_spans" USING btree ("user_id","machine","until_at");--> statement-breakpoint
CREATE INDEX "agent_spans_until_idx" ON "agent_spans" USING btree ("until_at");
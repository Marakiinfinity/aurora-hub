ALTER TABLE "queue_profiles" ADD COLUMN "owner" text;--> statement-breakpoint
CREATE UNIQUE INDEX "queue_profiles_owner_idx" ON "queue_profiles" USING btree ("owner");
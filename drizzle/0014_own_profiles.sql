ALTER TABLE "queue_profiles" ADD COLUMN "owner" text;--> statement-breakpoint
CREATE UNIQUE INDEX "queue_profiles_owner_idx" ON "queue_profiles" USING btree ("owner");--> statement-breakpoint
-- '@login' now names people's own labels: a shared profile called so keeps its labels under a new name.
UPDATE "queue_profiles" SET "name" = substr("name", 2) || ' (shared)' WHERE "owner" IS NULL AND "name" LIKE '@%';

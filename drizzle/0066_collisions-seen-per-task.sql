ALTER TABLE "collisions_seen" ADD COLUMN "logins" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Marks were one per task and person; a task's collisions are one item now: every old key is gone.
DELETE FROM "collisions_seen";

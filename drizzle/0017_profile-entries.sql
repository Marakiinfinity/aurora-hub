ALTER TABLE "queue_profiles" ADD COLUMN "entries" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Every label so far only ordered: each becomes a soft entry, in the same order.
UPDATE "queue_profiles" SET "entries" = (SELECT coalesce(jsonb_agg(jsonb_build_object('label', l.value, 'hard', false) ORDER BY l.n), '[]'::jsonb) FROM jsonb_array_elements_text("labels") WITH ORDINALITY AS l(value, n));

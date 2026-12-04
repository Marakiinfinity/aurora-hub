CREATE TABLE "person_areas" (
	"login" text PRIMARY KEY NOT NULL,
	"labels" jsonb NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_priorities" (
	"id" integer PRIMARY KEY NOT NULL,
	"focus" jsonb,
	"reviews_first" boolean DEFAULT false NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The team focus becomes the Focus: its first three labels, Focus only if any of its labels was a limit, and no
-- end (the Control room asks a planner for one). Reviews first if its first entry was PR review.
INSERT INTO "team_priorities" ("id", "focus", "reviews_first", "set_by", "set_at")
  SELECT 1,
    CASE WHEN jsonb_array_length(l."items") > 0 THEN jsonb_build_object(
      'items', l."items", 'follow', false, 'only', h."only", 'endsAt', NULL, 'untilMilestone', NULL,
      'setBy', c."set_by", 'setAt', to_jsonb(c."set_at")) END,
    coalesce(p."entries" -> 0 ? 'review', false), c."set_by", c."set_at"
  FROM "queue_choices" c JOIN "queue_profiles" p ON p."id" = c."profile_id",
  LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object('label', y.e ->> 'label') ORDER BY y.i), '[]'::jsonb) AS "items"
    FROM (SELECT x.e, x.i FROM jsonb_array_elements(p."entries") WITH ORDINALITY AS x(e, i)
          WHERE x.e ? 'label' ORDER BY x.i LIMIT 3) y
  ) l,
  LATERAL (
    SELECT coalesce(bool_or((e ->> 'hard')::boolean), false) AS "only"
    FROM jsonb_array_elements(p."entries") e WHERE e ? 'label'
  ) h
  WHERE c."scope" = '*team';--> statement-breakpoint
INSERT INTO "queue_log" ("by", "text")
  SELECT 'hub', 'the team focus "' || p."name" || '" became the Focus'
    || coalesce(' (its first three labels: ' || d."rest" || ' left out)', '') || ', with no end yet: give it one'
  FROM "queue_choices" c JOIN "queue_profiles" p ON p."id" = c."profile_id",
  LATERAL (
    SELECT string_agg(y."label", ', ' ORDER BY y.n) AS "rest"
    FROM (SELECT x.e ->> 'label' AS "label", row_number() OVER (ORDER BY x.i) AS n
          FROM jsonb_array_elements(p."entries") WITH ORDINALITY AS x(e, i) WHERE x.e ? 'label') y
    WHERE y.n > 3
  ) d
  WHERE c."scope" = '*team' AND EXISTS (SELECT 1 FROM jsonb_array_elements(p."entries") e WHERE e ? 'label');--> statement-breakpoint
-- Each person's profile, their own labels or a shared one set as theirs, becomes their Areas (its labels, in order).
INSERT INTO "person_areas" ("login", "labels", "set_by", "set_at")
  SELECT c."scope", l."labels", c."set_by", c."set_at"
  FROM "queue_choices" c JOIN "queue_profiles" p ON p."id" = c."profile_id",
  LATERAL (
    SELECT jsonb_agg(x.e ->> 'label' ORDER BY x.i) AS "labels"
    FROM jsonb_array_elements(p."entries") WITH ORDINALITY AS x(e, i) WHERE x.e ? 'label'
  ) l
  WHERE c."scope" <> '*team' AND l."labels" IS NOT NULL;--> statement-breakpoint
INSERT INTO "queue_log" ("by", "text")
  SELECT 'hub', CASE WHEN p."owner" IS NOT NULL THEN c."scope" || '''s own labels'
                     ELSE c."scope" || '''s profile "' || p."name" || '"' END
    || ' became their areas: ' || (SELECT string_agg(a, ', ') FROM jsonb_array_elements_text(pa."labels") a)
  FROM "queue_choices" c
  JOIN "queue_profiles" p ON p."id" = c."profile_id"
  JOIN "person_areas" pa ON pa."login" = c."scope"
  WHERE c."scope" <> '*team';
--> statement-breakpoint
INSERT INTO "queue_log" ("by", "text")
  SELECT 'hub', 'the team focus "' || p."name" || '" had PR review first: the reviews now come before new work, for everyone'
  FROM "queue_choices" c JOIN "queue_profiles" p ON p."id" = c."profile_id"
  WHERE c."scope" = '*team' AND coalesce(p."entries" -> 0 ? 'review', false);--> statement-breakpoint
-- What has no place now, said: a person's limits (areas only order), and a profile in use with no label.
INSERT INTO "queue_log" ("by", "text")
  SELECT 'hub', c."scope" || '''s limits now only order: '
    || string_agg(x.e ->> 'label', ', ' ORDER BY x.i)
  FROM "queue_choices" c JOIN "queue_profiles" p ON p."id" = c."profile_id",
  jsonb_array_elements(p."entries") WITH ORDINALITY AS x(e, i)
  WHERE c."scope" <> '*team' AND x.e ? 'label' AND (x.e ->> 'hard')::boolean
  GROUP BY c."scope";--> statement-breakpoint
INSERT INTO "queue_log" ("by", "text")
  SELECT 'hub', c."scope" || '''s profile "' || p."name" || '" has no label: no areas (PR review is the team''s switch now)'
  FROM "queue_choices" c JOIN "queue_profiles" p ON p."id" = c."profile_id"
  WHERE c."scope" <> '*team' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p."entries") e WHERE e ? 'label');

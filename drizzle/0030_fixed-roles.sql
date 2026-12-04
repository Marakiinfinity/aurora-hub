-- The roles are fixed: planner, maintainer, dev, qa, contributor. A sign-in team or login with any other
-- role becomes a contributor (the owner's choice: they see their own work until a planner widens it).
INSERT INTO "access_log" ("by", "text")
  SELECT 'hub', 'gave the team ' || "name" || ' the role contributor (was ' || "role" || '): the roles are fixed now'
  FROM "sign_in_teams" WHERE "role" NOT IN ('planner', 'maintainer', 'dev', 'qa', 'contributor');--> statement-breakpoint
UPDATE "sign_in_teams" SET "role" = 'contributor' WHERE "role" NOT IN ('planner', 'maintainer', 'dev', 'qa', 'contributor');--> statement-breakpoint
INSERT INTO "access_log" ("by", "text")
  SELECT 'hub', 'gave ' || "login" || ' the role contributor (was ' || "role" || '): the roles are fixed now'
  FROM "sign_in_people" WHERE "role" NOT IN ('planner', 'maintainer', 'dev', 'qa', 'contributor');--> statement-breakpoint
UPDATE "sign_in_people" SET "role" = 'contributor' WHERE "role" NOT IN ('planner', 'maintainer', 'dev', 'qa', 'contributor');--> statement-breakpoint
-- The other roles' rules go: nobody has those roles now. A planner sees everything: no rule either.
INSERT INTO "access_log" ("by", "text")
  SELECT 'hub', 'removed the ' || substr("scope", 6) || ' role''s rule: the roles are fixed now'
  FROM "access_rules"
  WHERE "scope" LIKE 'role:%' AND substr("scope", 6) NOT IN ('maintainer', 'dev', 'qa', 'contributor');--> statement-breakpoint
DELETE FROM "access_rules" WHERE "scope" LIKE 'role:%' AND substr("scope", 6) NOT IN ('maintainer', 'dev', 'qa', 'contributor');--> statement-breakpoint
-- Those signed in hold the roles GitHub gave at their last check: the same, at once, until the next one.
UPDATE "users" SET "roles" = (
  SELECT coalesce(jsonb_agg(DISTINCT CASE WHEN r IN ('planner', 'maintainer', 'dev', 'qa', 'contributor') THEN r ELSE 'contributor' END), '[]'::jsonb)
  FROM jsonb_array_elements_text("roles") AS r
) WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements_text("roles") AS r WHERE r NOT IN ('planner', 'maintainer', 'dev', 'qa', 'contributor')
);

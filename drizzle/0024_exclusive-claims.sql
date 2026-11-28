CREATE TABLE "issue_claims" (
	"number" integer PRIMARY KEY NOT NULL,
	"login" text NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The requests made so far become claims: for an issue asked for by more than one person, the first.
INSERT INTO "issue_claims" ("number", "login", "claimed_at")
SELECT DISTINCT ON ("number") "number", "login", "requested_at"
FROM "issue_requests"
ORDER BY "number", "requested_at", "login";

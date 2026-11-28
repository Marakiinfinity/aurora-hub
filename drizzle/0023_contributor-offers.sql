CREATE TABLE "issue_offers" (
	"number" integer NOT NULL,
	"login" text NOT NULL,
	"offered_by" text NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_offers_number_login_pk" PRIMARY KEY("number","login")
);
--> statement-breakpoint
CREATE TABLE "issue_requests" (
	"number" integer NOT NULL,
	"login" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_requests_number_login_pk" PRIMARY KEY("number","login")
);

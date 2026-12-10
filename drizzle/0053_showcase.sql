CREATE TABLE "showcase_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"blurb" text DEFAULT '' NOT NULL,
	"held" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "showcase_entry_prs" (
	"pr_number" integer PRIMARY KEY NOT NULL,
	"entry_id" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "showcase_pr_marks" (
	"pr_number" integer PRIMARY KEY NOT NULL,
	"mark" text NOT NULL,
	"by" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "showcase_entry_prs" ADD CONSTRAINT "showcase_entry_prs_entry_id_showcase_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."showcase_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "showcase_entry_prs_entry_idx" ON "showcase_entry_prs" USING btree ("entry_id");
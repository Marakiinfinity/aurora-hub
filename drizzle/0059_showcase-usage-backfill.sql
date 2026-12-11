CREATE TABLE "showcase_backfills" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"state" text NOT NULL,
	"prs" integer NOT NULL,
	"drafted" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"error" text,
	"by" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "showcase_usage" (
	"day" text NOT NULL,
	"kind" text NOT NULL,
	"model" text NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_read_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_tokens" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "showcase_usage_day_kind_model_pk" PRIMARY KEY("day","kind","model")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "showcase_backfills_one_running" ON "showcase_backfills" USING btree ("state") WHERE state = 'running';
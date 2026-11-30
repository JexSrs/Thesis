ALTER TABLE "bridge"."bridge" ADD COLUMN "folder" varchar(1020) DEFAULT '/Bridges/' NOT NULL;--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD COLUMN "signing_key" varchar(255);--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD COLUMN "sync" jsonb;
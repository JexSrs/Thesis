CREATE SCHEMA "acme";
--> statement-breakpoint
CREATE SCHEMA "bridge";
--> statement-breakpoint
CREATE SCHEMA "file";
--> statement-breakpoint
CREATE TABLE "acme"."account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"directory_url" varchar(512) NOT NULL,
	"account_key_pem" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bridge"."bridge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"client_id" varchar(255) NOT NULL,
	"client_secret" varchar(1020) NOT NULL,
	"tls_domain" varchar(255),
	"tls_cert_pem" text,
	"tls_key_pem" text,
	"tls_fingerprint" varchar(128),
	"tls_not_after" timestamp with time zone,
	"subdomain" varchar(255),
	"folder" varchar(1020) NOT NULL,
	"signing_key" varchar(255),
	"synced_at" timestamp with time zone,
	"sync" jsonb,
	"version" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file"."file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bridge_id" uuid NOT NULL,
	"inode" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"path" varchar(4092) NOT NULL,
	"size" bigint NOT NULL,
	"content_type" varchar(255) NOT NULL,
	"modified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file"."file" ADD CONSTRAINT "file_bridge_id_bridge_id_fk" FOREIGN KEY ("bridge_id") REFERENCES "bridge"."bridge"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_account_directory_url" ON "acme"."account" USING btree ("directory_url");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_bridge_client_id" ON "bridge"."bridge" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "idx_bridge_created_at" ON "bridge"."bridge" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_file_bridge_inode" ON "file"."file" USING btree ("bridge_id","inode");--> statement-breakpoint
CREATE INDEX "idx_file_path" ON "file"."file" USING btree ("path" varchar_pattern_ops);--> statement-breakpoint
CREATE INDEX "idx_file_name" ON "file"."file" USING btree ("name");--> statement-breakpoint
CREATE INDEX "idx_file_updated_at" ON "file"."file" USING btree ("updated_at");
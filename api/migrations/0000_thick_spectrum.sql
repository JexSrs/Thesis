-- Excerpt of the initial migration: the statements that create the bridge and ACME tables, and the file table with
-- its bridge columns (bridge_id, inode). The rest of the CRM's schema is omitted.

CREATE SCHEMA "acme";
CREATE SCHEMA "bridge";
CREATE SCHEMA "file";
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
	"organization_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" varchar(1020),
	"client_id" varchar(255) NOT NULL,
	"client_secret" varchar(1020) NOT NULL,
	"tls_domain" varchar(255),
	"tls_cert_pem" text,
	"tls_key_pem" text,
	"tls_fingerprint" varchar(128),
	"tls_not_after" timestamp with time zone,
	"subdomain" varchar(255),
	"custom_key" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_id" uuid,
	"updated_by_id" uuid,
	"abac" jsonb NOT NULL,
	"owner_id" uuid,
	"ui" json NOT NULL,
	"metadata" json NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file"."file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid,
	"bridge_id" uuid,
	"inode" varchar(255),
	"name" varchar(255) NOT NULL,
	"description" varchar(1020),
	"protected_url" varchar(1020),
	"external_url" varchar(1020),
	"size" integer NOT NULL,
	"content_type" varchar(255) NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"path" varchar(4092) NOT NULL,
	"needs_size_calculation" boolean DEFAULT false NOT NULL,
	"custom_key" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_id" uuid,
	"updated_by_id" uuid,
	"abac" jsonb NOT NULL,
	"owner_id" uuid,
	"ui" json NOT NULL,
	"metadata" json NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD CONSTRAINT "bridge_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "organization"."organization"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD CONSTRAINT "bridge_created_by_id_profile_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "user"."profile"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD CONSTRAINT "bridge_updated_by_id_profile_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "user"."profile"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ADD CONSTRAINT "bridge_owner_id_profile_id_fk" FOREIGN KEY ("owner_id") REFERENCES "user"."profile"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file"."file" ADD CONSTRAINT "file_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "organization"."organization"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file"."file" ADD CONSTRAINT "file_bridge_id_bridge_id_fk" FOREIGN KEY ("bridge_id") REFERENCES "bridge"."bridge"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file"."file" ADD CONSTRAINT "file_created_by_id_profile_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "user"."profile"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file"."file" ADD CONSTRAINT "file_updated_by_id_profile_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "user"."profile"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "file"."file" ADD CONSTRAINT "file_owner_id_profile_id_fk" FOREIGN KEY ("owner_id") REFERENCES "user"."profile"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_account_directory_url" ON "acme"."account" USING btree ("directory_url");--> statement-breakpoint
CREATE INDEX "idx_account_created_at" ON "acme"."account" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_account_updated_at" ON "acme"."account" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "idx_bridge_organization" ON "bridge"."bridge" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "idx_bridge_abac" ON "bridge"."bridge" USING gin ("abac");--> statement-breakpoint
CREATE INDEX "idx_bridge_created_by" ON "bridge"."bridge" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX "idx_bridge_updated_by" ON "bridge"."bridge" USING btree ("updated_by_id");--> statement-breakpoint
CREATE INDEX "idx_bridge_owner" ON "bridge"."bridge" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "idx_bridge_created_at" ON "bridge"."bridge" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_bridge_updated_at" ON "bridge"."bridge" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "idx_bridge_custom_key" ON "bridge"."bridge" USING gin ("custom_key");--> statement-breakpoint
CREATE INDEX "idx_file_name" ON "file"."file" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "idx_file_inode" ON "file"."file" USING btree ("inode","bridge_id") WHERE "file"."file"."inode" is not null;--> statement-breakpoint
CREATE INDEX "idx_file_organization" ON "file"."file" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "idx_file_abac" ON "file"."file" USING gin ("abac");--> statement-breakpoint
CREATE INDEX "idx_file_created_by" ON "file"."file" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX "idx_file_updated_by" ON "file"."file" USING btree ("updated_by_id");--> statement-breakpoint
CREATE INDEX "idx_file_owner" ON "file"."file" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "idx_file_created_at" ON "file"."file" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_file_updated_at" ON "file"."file" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "idx_file_custom_key" ON "file"."file" USING gin ("custom_key");--> statement-breakpoint

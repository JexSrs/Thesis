-- Excerpt: the bridge, file and ACME tables' ids default to UUIDv7. The same change to the other tables is omitted.

ALTER TABLE "acme"."account" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "bridge"."bridge" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "file"."file" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint

-- Excerpt: the bridge list's index on (organization_id, created_at, id), for paging. The same change to the other
-- tables is omitted.

DROP INDEX "bridge"."idx_bridge_organization";--> statement-breakpoint
CREATE INDEX "idx_bridge_organization_created_at" ON "bridge"."bridge" USING btree ("organization_id","created_at","id");--> statement-breakpoint

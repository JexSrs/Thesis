-- Excerpt: the bridge sync's unique key on (bridge_id, inode), in place of the earlier plain index. The other
-- statements of this migration (indexes of other tables) are omitted.

DROP INDEX "file"."idx_file_inode";--> statement-breakpoint
CREATE UNIQUE INDEX "idx_file_bridge_inode" ON "file"."file" USING btree ("bridge_id","inode");--> statement-breakpoint

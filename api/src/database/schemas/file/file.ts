import {InferInsertModel, InferSelectModel, sql} from 'drizzle-orm';
import {bigint, index, timestamp, uniqueIndex, uuid, varchar} from 'drizzle-orm/pg-core';
import {Bridge} from '../bridge/bridge';
import {fileSchema} from './_schema';

/**
 * Files as Files shows them. Here every row is a file a bridge mirrors: its metadata only, the file itself stays on
 * the bridge's computer. A row is keyed by its bridge and its identity there (`inode`, `<folder id>:<inode>`), so a
 * renamed or moved file keeps its row and id.
 */
export const File = fileSchema.table('file', {
    id: uuid('id').notNull().primaryKey().default(sql`gen_random_uuid()`),
    bridge_id: uuid('bridge_id').notNull().references(() => Bridge.id, {onDelete: 'cascade', onUpdate: 'cascade'}),
    inode: varchar('inode', {length: 255}).notNull(),

    name: varchar('name', {length: 255}).notNull(),
    /** Its folder in Files, a slash at each end (`/Reception PC/Scans/2026/`). */
    path: varchar('path', {length: 4092}).notNull(),
    size: bigint('size', {mode: 'number'}).notNull(),
    content_type: varchar('content_type', {length: 255}).notNull(),
    /** When it last changed on the bridge's computer. */
    modified_at: timestamp('modified_at', {mode: 'date', withTimezone: true}),

    created_at: timestamp('created_at', {mode: 'date', withTimezone: true}).notNull().defaultNow(),
    updated_at: timestamp('updated_at', {mode: 'date', withTimezone: true}).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
    // The bridge sync upserts on it.
    uniqueIndex('idx_file_bridge_inode').on(t.bridge_id, t.inode),
    index('idx_file_path').on(t.path.op('varchar_pattern_ops')),
    index('idx_file_name').on(t.name),
    index('idx_file_updated_at').on(t.updated_at),
]);

export type TFile = InferSelectModel<typeof File>;
export type TIFile = InferInsertModel<typeof File>;

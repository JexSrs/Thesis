import {InferInsertModel, InferSelectModel, sql} from 'drizzle-orm';
import {boolean, check, index, integer, json, jsonb, timestamp, uniqueIndex, uuid, varchar} from 'drizzle-orm/pg-core';
import {createInsertSchema, createSelectSchema, createUpdateSchema} from "drizzle-zod";
import {MetadataDto, PermissionDto, UIDto} from "../../../shared/dto/create.dto.js";
import {Organization} from "../organization/organization.js";
import {Profile} from "../user/profile.js";
import {fileSchema} from './_schema.js';
import {Bridge} from '../bridge/bridge.js';
import {FileBucket} from './bucket.js';
import {FileBucketMove} from './bucket_move.js';
import {TTables} from "../../table-config.js";

export const File = fileSchema.table('file', {
    id: uuid('id').notNull().primaryKey().default(sql`uuidv7()`),
    organization_id: uuid('organization_id').references(() => Organization.id, {onDelete: 'cascade', onUpdate: 'cascade'}),
    bridge_id: uuid('bridge_id').references(() => Bridge.id, {onDelete: 'cascade', onUpdate: 'cascade'}),
    inode: varchar('inode', {length: 255}),
    // Where its bytes are: null for Curify's storage.
    bucket_id: uuid('bucket_id').references(() => FileBucket.id, {onUpdate: 'cascade'}),
    // The move a member chose it for, until it has arrived.
    move_id: uuid('move_id').references(() => FileBucketMove.id, {onDelete: 'set null', onUpdate: 'cascade'}),

    name: varchar('name', {length: 255}).notNull(),
    description: varchar('description', {length: 1020}),

    protected_url: varchar('protected_url', {length: 1020}),
    external_url: varchar('external_url', {length: 1020}),
    size: integer('size').notNull(),
    content_type: varchar('content_type', {length: 255}).notNull(),
    sha256: varchar('sha256', {length: 64}).notNull(),
    path: varchar('path', {length: 4092}).notNull(),

    needs_size_calculation: boolean('needs_size_calculation').notNull().default(false),

    // The record a file belongs to (a chat channel's upload, then its message), outside the Files library: read through
    // that record alone, and gone with it. None is a library file.
    holder_type: varchar('holder_type', {length: 255}).$type<TTables>(),
    holder_id: uuid('holder_id'),

    custom_key: jsonb('custom_key').$type<string[]>(),

    created_at: timestamp('created_at', {mode: 'date', withTimezone: true}).notNull().defaultNow(),
    updated_at: timestamp('updated_at', {mode: 'date', withTimezone: true}).notNull().defaultNow().$onUpdate(() => new Date()),
    created_by_id: uuid('created_by_id').references(() => Profile.id, {onDelete: 'set null', onUpdate: 'cascade'}),
    updated_by_id: uuid('updated_by_id').references(() => Profile.id, {onDelete: 'set null', onUpdate: 'cascade'}),

    abac: jsonb('abac').notNull().$type<InstanceType<typeof PermissionDto>[]>(),
    owner_id: uuid('owner_id').references(() => Profile.id, {onDelete: 'set null', onUpdate: 'cascade'}),

    ui: json('ui').notNull().$type<InstanceType<typeof UIDto>>(),
    metadata: json('metadata').notNull().$type<InstanceType<typeof MetadataDto>>(),
}, (t) => [
    index('idx_file_name').on(t.organization_id, t.name),
    // The bridge sync upserts on it.
    uniqueIndex('idx_file_bridge_inode').on(t.bridge_id, t.inode),
    index('idx_file_path').on(t.organization_id, t.path.op('varchar_pattern_ops')),
    index('idx_file_sha256').on(t.organization_id, t.sha256),
    index('idx_file_bucket').on(t.bucket_id, t.id),
    index('idx_file_move').on(t.move_id, t.id),
    index('idx_file_organization_updated_at').on(t.organization_id, t.updated_at, t.id),
    index('idx_file_organization_created_at').on(t.organization_id, t.created_at),
    index('idx_file_abac').using('gin', t.abac),
    index('idx_file_created_by').on(t.created_by_id),
    index('idx_file_updated_by').on(t.updated_by_id),
    index('idx_file_owner').on(t.owner_id),
    index('idx_file_created_at').on(t.created_at),
    index('idx_file_updated_at').on(t.updated_at),
    index('idx_file_custom_key').using('gin', t.custom_key),
    index('idx_file_holder').on(t.holder_type, t.holder_id),
    check('file_holder_whole', sql`(${t.holder_type} IS NULL) = (${t.holder_id} IS NULL)`),
]);

export type TFile = InferSelectModel<typeof File>;
export type TIFile = InferInsertModel<typeof File>;

export const ZFile = {
    select: createSelectSchema(File),
    insert: createInsertSchema(File),
    update: createUpdateSchema(File),
};

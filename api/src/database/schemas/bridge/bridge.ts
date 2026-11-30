import {InferInsertModel, InferSelectModel, sql} from 'drizzle-orm';
import {index, integer, json, jsonb, text, timestamp, uuid, varchar} from 'drizzle-orm/pg-core';
import {createInsertSchema, createSelectSchema, createUpdateSchema} from "drizzle-zod";
import {MetadataDto, PermissionDto, UIDto} from "../../../shared/dto/create.dto.js";
import {Profile} from "../user/profile.js";
import {bridgeSchema} from './_schema.js';
import {Organization} from "../organization/organization.js";

export const BridgeSyncMode = ['full', 'incremental'] as const;
export type TBridgeSyncMode = typeof BridgeSyncMode[number];

export type TBridgeSyncSummary = {
    mode: TBridgeSyncMode;
    upserted: number;
    deleted: number;
};

export const Bridge = bridgeSchema.table('bridge', {
    id: uuid('id').notNull().primaryKey().default(sql`uuidv7()`),
    organization_id: uuid('organization_id').notNull().references(() => Organization.id, {onDelete: 'cascade', onUpdate: 'cascade'}),

    name: varchar('name', {length: 255}).notNull(),
    description: varchar('description', {length: 1020}),

    client_id: varchar('client_id', {length: 255}).notNull(),
    client_secret: varchar('client_secret', {length: 1020}).notNull(),
    
    tls_domain: varchar('tls_domain', {length: 255}),
    tls_cert_pem: text('tls_cert_pem'),
    tls_key_pem: text('tls_key_pem'),
    tls_fingerprint: varchar('tls_fingerprint', {length: 128}),
    tls_not_after: timestamp('tls_not_after', {mode: 'date', withTimezone: true}),
    
    subdomain: varchar('subdomain', {length: 255}),

    folder: varchar('folder', {length: 1020}).notNull().default('/Bridges/'),
    signing_key: varchar('signing_key', {length: 255}),
    synced_at: timestamp('synced_at', {mode: 'date', withTimezone: true}),
    sync: jsonb('sync').$type<TBridgeSyncSummary>(),

    /** The version its last heartbeat said. Null until one says it. */
    version: varchar('version', {length: 255}),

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
    index('idx_bridge_organization_created_at').on(t.organization_id, t.created_at, t.id),
    index('idx_bridge_abac').using('gin', t.abac),
    index('idx_bridge_created_by').on(t.created_by_id),
    index('idx_bridge_updated_by').on(t.updated_by_id),
    index('idx_bridge_owner').on(t.owner_id),
    index('idx_bridge_created_at').on(t.created_at),
    index('idx_bridge_updated_at').on(t.updated_at),
    index('idx_bridge_custom_key').using('gin', t.custom_key),
]);

export type TBridge = InferSelectModel<typeof Bridge>;
export type TIBridge = InferInsertModel<typeof Bridge>;

export const ZBridge = {
    select: createSelectSchema(Bridge),
    insert: createInsertSchema(Bridge),
    update: createUpdateSchema(Bridge),
};
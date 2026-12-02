import {InferInsertModel, InferSelectModel, sql} from 'drizzle-orm';
import {index, jsonb, text, timestamp, uniqueIndex, uuid, varchar} from 'drizzle-orm/pg-core';
import {bridgeSchema} from './_schema';

export const BridgeSyncMode = ['full', 'incremental'] as const;
export type TBridgeSyncMode = typeof BridgeSyncMode[number];

export type TBridgeSyncSummary = {
    mode: TBridgeSyncMode;
    upserted: number;
    deleted: number;
};

export const Bridge = bridgeSchema.table('bridge', {
    id: uuid('id').notNull().primaryKey().default(sql`gen_random_uuid()`),

    name: varchar('name', {length: 255}).notNull(),

    client_id: varchar('client_id', {length: 255}).notNull(),
    /** bcrypt hash made by pgcrypto: `crypt(secret, gen_salt('bf', 12))`. */
    client_secret: varchar('client_secret', {length: 1020}).notNull(),

    tls_domain: varchar('tls_domain', {length: 255}),
    tls_cert_pem: text('tls_cert_pem'),
    tls_key_pem: text('tls_key_pem'),
    tls_fingerprint: varchar('tls_fingerprint', {length: 128}),
    tls_not_after: timestamp('tls_not_after', {mode: 'date', withTimezone: true}),

    /** The bridge's id without dashes: its certificate is `*.<subdomain>.<BRIDGE_TLS_DOMAIN>`. */
    subdomain: varchar('subdomain', {length: 255}),

    /** Its folder in Files, a slash at each end (`/Reception PC/`): each folder it syncs is a subfolder of it. */
    folder: varchar('folder', {length: 1020}).notNull(),
    /** Signs the links to its files (HMAC-SHA256); the bridge checks them with the same key. */
    signing_key: varchar('signing_key', {length: 255}),
    synced_at: timestamp('synced_at', {mode: 'date', withTimezone: true}),
    sync: jsonb('sync').$type<TBridgeSyncSummary>(),

    /** The version its last heartbeat said. Null until one says it. */
    version: varchar('version', {length: 255}),

    created_at: timestamp('created_at', {mode: 'date', withTimezone: true}).notNull().defaultNow(),
    updated_at: timestamp('updated_at', {mode: 'date', withTimezone: true}).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
    uniqueIndex('idx_bridge_client_id').on(t.client_id),
    index('idx_bridge_created_at').on(t.created_at),
]);

export type TBridge = InferSelectModel<typeof Bridge>;
export type TIBridge = InferInsertModel<typeof Bridge>;

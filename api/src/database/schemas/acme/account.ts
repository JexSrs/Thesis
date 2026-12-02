import {InferInsertModel, InferSelectModel, sql} from 'drizzle-orm';
import {text, timestamp, uniqueIndex, uuid, varchar} from 'drizzle-orm/pg-core';
import {acmeSchema} from './_schema';

/** The Let's Encrypt account key, one per ACME directory. */
export const ACMEAccount = acmeSchema.table('account', {
    id: uuid('id').notNull().primaryKey().default(sql`gen_random_uuid()`),

    directory_url: varchar('directory_url', {length: 512}).notNull(),
    account_key_pem: text('account_key_pem').notNull(),

    created_at: timestamp('created_at', {mode: 'date', withTimezone: true}).notNull().defaultNow(),
    updated_at: timestamp('updated_at', {mode: 'date', withTimezone: true}).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
    uniqueIndex('idx_account_directory_url').on(t.directory_url),
]);

export type TACMEAccount = InferSelectModel<typeof ACMEAccount>;
export type TIACMEAccount = InferInsertModel<typeof ACMEAccount>;

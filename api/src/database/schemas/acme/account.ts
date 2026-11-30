import {InferInsertModel, InferSelectModel, sql} from 'drizzle-orm';
import {index, timestamp, uuid, varchar, text, uniqueIndex} from 'drizzle-orm/pg-core';
import {createInsertSchema, createSelectSchema, createUpdateSchema} from "drizzle-zod";
import {acmeSchema} from './_schema.js';

export const ACMEAccount = acmeSchema.table('account', {
    id: uuid('id').notNull().primaryKey().default(sql`uuidv7()`),

    directory_url: varchar('directory_url', {length: 512}).notNull(),
    account_key_pem: text('account_key_pem').notNull(),

    created_at: timestamp('created_at', {mode: 'date', withTimezone: true}).notNull().defaultNow(),
    updated_at: timestamp('updated_at', {mode: 'date', withTimezone: true}).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [
    uniqueIndex('idx_account_directory_url').on(t.directory_url),
    index('idx_account_created_at').on(t.created_at),
    index('idx_account_updated_at').on(t.updated_at),
]);

export type TACMEAccount = InferSelectModel<typeof ACMEAccount>;
export type TIACMEAccount = InferInsertModel<typeof ACMEAccount>;

export const ZACMEAccount = {
    select: createSelectSchema(ACMEAccount),
    insert: createInsertSchema(ACMEAccount),
    update: createUpdateSchema(ACMEAccount),
};
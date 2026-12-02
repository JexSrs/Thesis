import {drizzle, NodePgDatabase} from 'drizzle-orm/node-postgres';
import {Pool} from 'pg';
import {environment} from '../environment';
import * as schema from './schemas';

export const pool = new Pool({connectionString: environment.DATABASE_URL, max: 10});

export const drizzledb: NodePgDatabase<typeof schema> = drizzle(pool, {schema});

export type TTransaction = Parameters<Parameters<typeof drizzledb.transaction>[0]>[0];

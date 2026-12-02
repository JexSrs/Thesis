import {Logger} from '@nestjs/common';
import {migrate} from 'drizzle-orm/node-postgres/migrator';
import {join} from 'node:path';
import {drizzledb} from './index';

/** `migrations/` beside `dist/` (and beside `src/` when run from the sources). */
export const MIGRATIONS_FOLDER = join(__dirname, '..', '..', 'migrations');

/** Runs the migrations not applied yet, in order; drizzle keeps which ran in `drizzle.__drizzle_migrations`. */
export async function runMigrations() {
    const logger = new Logger('Migrations');
    logger.log(`applying pending migrations from ${MIGRATIONS_FOLDER}`);
    await migrate(drizzledb, {migrationsFolder: MIGRATIONS_FOLDER});
    logger.log('migrations up to date');
}

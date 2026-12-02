import {defineConfig} from 'drizzle-kit';

try {
    process.loadEnvFile('.env');
} catch {
    // No .env: the settings come from the environment.
}

export default defineConfig({
    dialect: 'postgresql',
    schema: './src/database/schemas/index.ts',
    out: './migrations',
    dbCredentials: {
        url: process.env.DATABASE_URL ?? 'postgres://curify:curify@localhost:5432/curify',
    },
});

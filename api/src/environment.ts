import {z} from 'zod';

// A local `.env` is read when there is one; variables already set in the environment win.
try {
    process.loadEnvFile('.env');
} catch {
    // No .env: the settings come from the environment.
}

const bool = (fallback: boolean) => z.enum(['true', 'false', '1', '0']).optional().transform(it => it === undefined ? fallback : it === 'true' || it === '1');
const int = (fallback: number) => z.coerce.number().int().min(0).default(fallback);

const ZEnvironment = z.object({
    PORT: int(8080),

    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    /** Run the pending migrations in `migrations/` when the API starts. */
    MIGRATE_ON_START: bool(true),

    /** The one bearer token of the user-facing routes and the `/users` socket. Stands in for the CRM's users and roles. */
    ADMIN_TOKEN: z.string().min(16, 'ADMIN_TOKEN must be at least 16 characters'),

    /** The portal's origin(s), comma-separated: CORS here, and `allowed_origin` for the bridges' file links. */
    PORTAL_ORIGIN: z.string().default('https://portal.curifyapp.com').transform(it => it.split(',').map(o => o.trim().replace(/\/+$/, '')).filter(Boolean)),

    // ==========================
    // Bridges
    // ==========================
    BRIDGE_PAIRING_TIMEOUT: int(15 * 60 * 1000),
    BRIDGE_TLS_ENABLED: bool(false),
    BRIDGE_TLS_DOMAIN: z.string().default('lan.curifyapp.com'),
    BRIDGE_TLS_RENEW_DAYS: int(30),

    ACME_DIRECTORY_URL: z.string().default('https://acme-v02.api.letsencrypt.org/directory'),
    ACME_CONTACT_EMAIL: z.string().default('admin@curifyapp.com'),

    OPENDNS_ADMIN_URL: z.string().default(''),
    OPENDNS_ADMIN_TOKEN: z.string().default(''),
});

const parsed = ZEnvironment.safeParse(process.env);
if (!parsed.success) {
    const problems = parsed.error.issues.map(it => `  ${it.path.join('.')}: ${it.message}`).join('\n');
    throw new Error(`invalid environment:\n${problems}`);
}

export const environment = parsed.data;

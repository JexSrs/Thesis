import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const ZHeartbeat = z.object({
    base_url: z.url({protocol: /^https?$/}).optional().describe('Its HTTP address on the LAN.'),
    msdns_url: z.url({protocol: /^https?$/}).optional().describe('Its HTTP address by mDNS host name.'),
    tls_base_url: z.url({protocol: /^https?$/}).optional().describe('Its HTTPS address, once it has its certificate.'),
    version: z.string().min(1).max(255),
    free_bytes: z.number().int().min(0).optional().describe('The least free space among its folders.'),
    sync_error: z.string().max(255 * 20).optional(),
    sync_error_at: z.string().max(255 * 20).optional(),
    tls_fingerprint: z.string().max(255).optional().describe('SHA-256 of the certificate it has (hex).'),
    has_signing_key: z.boolean().optional().describe('False when it has no key to check file links with: the answer brings one.'),
    files: z.number().int().min(0).optional(),
    skipped: z.number().int().min(0).optional(),
    /** Each folder it syncs, its name the first level inside its folder in Files. */
    folders: z.array(z.object({
        name: z.string().min(1).max(255),
        path: z.string().max(4092),
        free_bytes: z.number().int().min(0).optional(),
    })).max(50).optional(),
    os: z.string().max(64).optional(),
    arch: z.string().max(16).optional(),
    hostname: z.string().max(255).optional(),
});

export class HeartbeatDto extends createZodDto(ZHeartbeat) {}

/** A heartbeat as Redis keeps it: the body, with whose it is and when it came. */
export type THeartbeat = Omit<z.infer<typeof ZHeartbeat>, 'has_signing_key'> & {id: string; last_seen_at: string};

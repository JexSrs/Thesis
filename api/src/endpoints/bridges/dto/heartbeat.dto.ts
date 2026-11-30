import {createZodDto} from "nestjs-zod";
import {z} from "zod";

export const ZHeartbeat = z.object({
    id: z.string().optional(),
    last_seen_at: z.string().optional(),
    base_url: z.url({protocol: /^https?$/}).optional(),
    msdns_url: z.url({protocol: /^https?$/}).optional(),
    tls_base_url: z.url({protocol: /^https?$/}).optional(),
    version: z.string().min(1).max(255),
    free_bytes: z.number().int().min(0).optional(),
    sync_error: z.string().max(255 * 20).optional(),
    sync_error_at: z.string().max(255 * 20).optional(),
    tls_fingerprint: z.string().max(255).optional(),
    has_signing_key: z.boolean().optional(),
    files: z.number().int().min(0).optional(),
    skipped: z.number().int().min(0).optional(),
    data_root: z.string().max(4092).optional(),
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

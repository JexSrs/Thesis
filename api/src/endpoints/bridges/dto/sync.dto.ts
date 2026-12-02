import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';
import {BridgeSyncMode} from '../../../database/schemas';

export const MAX_SYNC_ENTRIES = 150 * 1000;

export const ZSyncFileItem = z.object({
    name: z.string().min(1).max(255),
    path: z.string().max(4092).regex(/^\/.*[^/]$/).describe('The file on the bridge, under its synced folder\'s name (/Scans/2026/a.pdf).'),
    size: z.number().int().min(0),
    content_type: z.string().max(255).optional(),
    inode: z.string().min(1).max(128).describe('Its identity on the bridge: <folder id>:<inode>.'),
    modified_at: z.iso.datetime({offset: true}).optional(),
});

export const ZSync = z.object({
    mode: z.enum(BridgeSyncMode),
    files: z.array(ZSyncFileItem).max(MAX_SYNC_ENTRIES),
    deleted: z.array(z.string().min(1).max(128)).max(MAX_SYNC_ENTRIES).optional().describe('The identities (inode) of the files gone.'),
});

export class SyncDto extends createZodDto(ZSync) {}

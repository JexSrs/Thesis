import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const SortBy = ['name', 'size', 'modified_at', 'updated_at', 'created_at'] as const;

export const ZSearchFiles = z.object({
    path: z.string().max(4092).optional().describe('Browse this folder (/Reception PC/Scans/): its files, and its subfolders. With search, search under it.'),
    search: z.string().min(1).max(255).optional().describe('Files whose name holds this text, any case.'),
    bridge_id: z.uuid().optional().describe('Files of this bridge.'),
    sort_by: z.enum(SortBy).default('name'),
    order: z.enum(['asc', 'desc']).default('asc'),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
});

export class SearchFilesDto extends createZodDto(ZSearchFiles) {}

import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const ZUpdateFolder = z.object({
    path: z.string().min(1).max(1020).describe('The folder (/Reception PC/Scans/old/).'),
    name: z.string().min(1).max(255).regex(/^[^/\\\u0000-\u001f]+$/).optional().describe('Its new name.'),
    parent: z.string().min(1).max(1020).optional().describe('Move it into this folder, in the same synced folder.'),
}).refine(it => it.name != null || it.parent != null, {message: 'name or parent is required', path: ['name']});

export class UpdateFolderDto extends createZodDto(ZUpdateFolder) {}

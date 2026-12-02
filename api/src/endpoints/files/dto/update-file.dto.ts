import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const ZFileName = z.string().min(1).max(255).regex(/^[^/\\\u0000-\u001f]+$/).refine(it => it !== '.' && it !== '..', 'not a file name');

export const ZUpdateFile = z.object({
    name: ZFileName.optional().describe('The file\'s new name, with its extension.'),
    path: z.string().min(1).max(1020).optional().describe('Move it to this folder (/Reception PC/Scans/2026/), in the same synced folder.'),
}).refine(it => it.name != null || it.path != null, {message: 'name or path is required', path: ['name']});

export class UpdateFileDto extends createZodDto(ZUpdateFile) {}

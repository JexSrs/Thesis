import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const ZDeleteFolder = z.object({
    path: z.string().min(1).max(1020).describe('The folder (/Reception PC/Scans/old/).'),
    delete_files: z.enum(['true', 'false']).describe('Delete the files in it too (true), or move them to destination (false).'),
    destination: z.string().min(1).max(1020).optional().describe('Where its files go when delete_files is false.'),
}).refine(it => it.delete_files === 'true' || it.destination != null, {message: 'destination is required when delete_files is false', path: ['destination']});

export class DeleteFolderDto extends createZodDto(ZDeleteFolder) {}

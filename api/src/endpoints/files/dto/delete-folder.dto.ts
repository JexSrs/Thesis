import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {TransformBoolean} from "../../../shared/transformers/TransformBoolean.js";
import {TransformPath} from "../../../shared/transformers/TransformPath.js";

export const ZDeleteFolder = z.object({
    path: z.preprocess(TransformPath, z.string().max(1020).refine(it => it !== '/')).describe('The folder, as a path (/contracts/2026).'),
    delete_files: z.preprocess(TransformBoolean, z.boolean()).describe('Delete the files in it too (true), or move them to destination (false).'),
    destination: z.preprocess(TransformPath, z.string().max(1020)).optional().describe('Where its files go when delete_files is false.'),
}).refine(it => it.delete_files || it.destination != null, {message: 'destination is required when delete_files is false', path: ['destination']});

export class DeleteFolderDto extends createZodDto(ZDeleteFolder) {}

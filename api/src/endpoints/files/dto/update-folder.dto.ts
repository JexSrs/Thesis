import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {TransformPath} from "../../../shared/transformers/TransformPath.js";

export const ZUpdateFolder = z.object({
    path: z.preprocess(TransformPath, z.string().max(1020).refine(it => it !== '/')).describe('The folder, as a path (/contracts/2026).'),
    name: z.string().min(1).max(255).regex(/^[^/]+$/).optional().describe('Its new name.'),
    parent: z.preprocess(TransformPath, z.string().max(1020)).optional().describe('Move it into this folder.'),
}).refine(it => it.name != null || it.parent != null, {message: 'name or parent is required', path: ['name']});

export class UpdateFolderDto extends createZodDto(ZUpdateFolder) {}

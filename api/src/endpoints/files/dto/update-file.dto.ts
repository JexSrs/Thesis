import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {ZUpdate} from "../../../shared/dto/update.dto.js";
import {ZAddResourceLink, ZRemoveResourceLink} from "../../../shared/dto/resource-link.dto.js";
import {TransformPath} from "../../../shared/transformers/TransformPath.js";

export const ZUpdateFile = ZUpdate.extend({
    name: z.string().min(1).max(255).regex(/^[^/\\\u0000-\u001f]+$/).refine(it => it !== '.' && it !== '..').optional().describe('The file\'s name, with its extension.'),
    description: z.string().min(1).max(1020).optional().describe('What the file is.'),
    path: z.preprocess(TransformPath, z.string().max(1020)).optional().describe('Move it to this folder (/contracts/2026).'),
    add_resources: z.array(ZAddResourceLink).optional().describe('Records to attach it to.'),
    remove_resources: z.array(ZRemoveResourceLink).optional().describe('Records to take it off.'),
});

export class UpdateFileDto extends createZodDto(ZUpdateFile) {}

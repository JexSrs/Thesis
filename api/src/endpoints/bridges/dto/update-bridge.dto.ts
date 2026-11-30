import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {ZUpdate} from "../../../shared/dto/update.dto.js";
import {TransformPath} from "../../../shared/transformers/TransformPath.js";

export const ZUpdateBridge = ZUpdate.extend({
    name: z.string().min(3).max(255).optional(),
    description: z.string().min(1).max(1020).optional(),
    folder: z.preprocess(TransformPath, z.string().max(1020).refine(it => it !== '/' && !it.includes('//'))).optional(),
});

export class UpdateBridgeDto extends createZodDto(ZUpdateBridge) {}

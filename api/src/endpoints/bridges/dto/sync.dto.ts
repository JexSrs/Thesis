import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {BridgeSyncMode} from "../../../database/schemas/index.js";
import {zISODateString} from "../../../shared/validators/ISODate.validator.js";

export const ZSyncFileItem = z.object({
    name: z.string().min(1).max(255),
    path: z.string().max(4092).regex(/^\/.*[^/]$/),
    size: z.number().int().min(0),
    content_type: z.string().min(1).max(255),
    inode: z.string().min(1).max(128),
    modified_at: zISODateString().optional(),
});

export class SyncFileItemDto extends createZodDto(ZSyncFileItem) {}

export const ZSync = z.object({
    mode: z.enum(BridgeSyncMode),
    files: z.array(ZSyncFileItem).max(150 * 1000),
    deleted: z.array(z.string().min(1).max(128)).max(150 * 1000).optional(),
});

export class SyncDto extends createZodDto(ZSync) {}

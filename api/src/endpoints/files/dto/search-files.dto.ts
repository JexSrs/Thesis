import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {ZSearch} from "../../../shared/dto/search.dto.js";
import {TransformArray} from "../../../shared/transformers/TransformArray.js";
import {TransformBoolean} from "../../../shared/transformers/TransformBoolean.js";
import {TransformNumber} from "../../../shared/transformers/TransformNumber.js";
import {TransformPath} from "../../../shared/transformers/TransformPath.js";
import {BUCKET_PLATFORM, FileKinds} from "../utils/file-filters.js";
import {RECORD_TABLES} from "../../../shared/utils/linked-records.js";
import {zNumberRange} from "../../../shared/validators/NumberRange.validator.js";

export const SortBy = ['name', 'size', 'created_at', 'updated_at'] as const;
export type TSortBy = typeof SortBy[number];

export const ZSearchFiles = ZSearch.extend({
    path: z.preprocess(TransformPath, z.string()).optional().describe('Files in this folder, as a path (/contracts/2026); its subfolders\' too in statistics.'),
    sha256: z.string().min(64).max(64).optional().describe('The file whose content has this SHA-256 hash.'),
    inode: z.string().min(1).max(255).optional().describe('The file with this inode on its bridge.'),
    bridge_id: z.uuid().optional().describe('Files of this bridge (an on-premises device).'),
    sort_by: z.enum(SortBy).default('created_at').describe('What the list is sorted by.'),
    resource_type: z.enum(RECORD_TABLES).optional().describe('Files on records of this kind (contact.contact, business.lead…).'),
    resource_id: z.string().min(1).max(255).optional().describe('Files on this record, with resource_type (not always a uuid).'),
    auto_retrieve: z.preprocess(TransformBoolean, z.boolean()).optional().describe('Files shown with their record (true), or only linked (false).'),
    kind: z.preprocess(TransformArray, z.array(z.enum(FileKinds))).optional().describe('Files of any of these kinds.'),
    size: zNumberRange().optional().describe('Files whose size in bytes lies in [min, max]; either may be null.'),
    linked: z.preprocess(TransformBoolean, z.boolean()).optional().describe('Files attached to some record (true), or to none (false).'),
    bucket_id: z.preprocess(TransformArray, z.array(z.union([z.literal(BUCKET_PLATFORM), z.uuid()]))).optional().describe('Files kept in any of these storages: platform for the platform\'s own, else a bucket\'s id.'),
});

export class SearchFilesDto extends createZodDto(ZSearchFiles) {}

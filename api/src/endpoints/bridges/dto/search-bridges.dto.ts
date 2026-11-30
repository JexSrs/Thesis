import {createZodDto} from "nestjs-zod";
import {z} from "zod";
import {ZSearch} from "../../../shared/dto/search.dto.js";
import {TransformBoolean} from "../../../shared/transformers/TransformBoolean.js";

export const SortBy = ['name', 'created_at', 'updated_at'] as const;
export type TSortBy = typeof SortBy[number];

// Whether it was heard from in the last five minutes (`online`, as its row and the figures say): kept in the cache
// rather than a column.
export const ZBridgeLiveFilters = {
    online: z.preprocess(TransformBoolean, z.boolean()).optional().describe('Bridges heard from in the last five minutes (true), or not (false).'),
};

export const ZSearchBridges = ZSearch.extend({
    ...ZBridgeLiveFilters,
    sort_by: z.enum(SortBy).default('created_at').describe('What the list is sorted by.'),
});

export class SearchBridgesDto extends createZodDto(ZSearchBridges) {}

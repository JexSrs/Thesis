import {createZodDto} from "nestjs-zod";
import {z} from "zod";

export const ZClaim = z.object({
    code: z.string().min(0).max(255),
    base_url: z.url({protocol: /^https?$/}).optional(),
    name: z.string().max(255).optional(),
});

export class ClaimDto extends createZodDto(ZClaim) {}

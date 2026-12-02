import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const ZUpdateBridge = z.object({
    name: z.string().trim().min(3).max(255).describe('Its new name; its folder in Files follows it.'),
});

export class UpdateBridgeDto extends createZodDto(ZUpdateBridge) {}

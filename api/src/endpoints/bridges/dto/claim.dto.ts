import {createZodDto} from 'nestjs-zod';
import {z} from 'zod';

export const ZClaim = z.object({
    code: z.string().min(1).max(255).describe('The pairing code the portal showed.'),
    base_url: z.url({protocol: /^https?$/}).optional().describe('Where the bridge serves its files on the LAN (http://192.168.1.50:6789).'),
    name: z.string().max(255).optional().describe('Its name; the computer\'s host name.'),
});

export class ClaimDto extends createZodDto(ZClaim) {}

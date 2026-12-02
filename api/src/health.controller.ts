import {Controller, Get, HttpStatus} from '@nestjs/common';
import {ApiOperation, ApiTags} from '@nestjs/swagger';
import {sql} from 'drizzle-orm';
import {drizzledb} from './database';
import {RedisService} from './services/redis/redis.service';
import {Public} from './shared/auth/public.decorator';
import {Exception} from './shared/exceptions/exception';

@ApiTags('health')
@Controller()
export class HealthController {
    constructor(private readonly redis: RedisService) {
    }

    @Get('/healthz')
    @Public()
    @ApiOperation({summary: 'Whether the API can reach Postgres and Redis.'})
    async healthz() {
        try {
            await drizzledb.execute(sql`select 1`);
            await this.redis.ping();
        } catch (e) {
            throw new Exception(`unhealthy: ${(e as Error).message}`, HttpStatus.SERVICE_UNAVAILABLE, 'general.unhealthy');
        }
        return {status: 'ok'};
    }
}

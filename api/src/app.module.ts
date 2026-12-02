import {Module} from '@nestjs/common';
import {APP_FILTER, APP_GUARD, APP_PIPE} from '@nestjs/core';
import {ScheduleModule} from '@nestjs/schedule';
import {ThrottlerModule} from '@nestjs/throttler';
import {ZodValidationPipe} from 'nestjs-zod';
import {BridgesModule} from './endpoints/bridges/bridges.module';
import {FilesModule} from './endpoints/files/files.module';
import {UsersModule} from './endpoints/users/users.module';
import {HealthController} from './health.controller';
import {RedisModule} from './services/redis/redis.module';
import {AdminGuard} from './shared/auth/admin.guard';
import {AllExceptionsFilter} from './shared/exceptions/exception.filter';

@Module({
    imports: [
        ScheduleModule.forRoot(),
        // Used by `POST /bridges/claim` only (its own ThrottlerGuard): 10 requests per minute per address.
        ThrottlerModule.forRoot([{name: 'default', ttl: 60_000, limit: 10}]),
        RedisModule,
        UsersModule,
        BridgesModule,
        FilesModule,
    ],
    controllers: [HealthController],
    providers: [
        {provide: APP_GUARD, useClass: AdminGuard},
        {provide: APP_PIPE, useClass: ZodValidationPipe},
        {provide: APP_FILTER, useClass: AllExceptionsFilter},
    ],
})
export class AppModule {
}

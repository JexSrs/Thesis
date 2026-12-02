import {Injectable, OnModuleDestroy} from '@nestjs/common';
import Redis from 'ioredis';
import {environment} from '../../environment';

/** Redis, with values kept as JSON. Holds the pairing codes, heartbeats, socket contacts and cached device checks. */
@Injectable()
export class RedisService implements OnModuleDestroy {
    readonly client = new Redis(environment.REDIS_URL, {maxRetriesPerRequest: 3});

    async onModuleDestroy() {
        this.client.disconnect();
    }

    async get<T>(key: string): Promise<T | null> {
        return parse<T>(await this.client.get(key));
    }

    /** `ttl` in seconds. */
    async set(key: string, value: unknown, ttl?: number) {
        const raw = JSON.stringify(value);
        if (ttl) await this.client.set(key, raw, 'EX', ttl);
        else await this.client.set(key, raw);
    }

    /** Sets it only when absent; answers whether it did. `ttl` in seconds. */
    async setIfAbsent(key: string, value: unknown, ttl: number) {
        return (await this.client.set(key, JSON.stringify(value), 'EX', ttl, 'NX')) === 'OK';
    }

    /** Reads and deletes in one step (Redis GETDEL), so only one caller ever gets it. */
    async getdel<T>(key: string): Promise<T | null> {
        return parse<T>(await this.client.getdel(key));
    }

    async del(...keys: string[]) {
        if (keys.length) await this.client.del(...keys);
    }

    /** The values found, in no particular order; missing keys are left out. */
    async mget<T>(keys: string[]): Promise<T[]> {
        if (!keys.length) return [];
        return (await this.client.mget(...keys)).map(it => parse<T>(it)).filter((it): it is Awaited<T> => it != null) as T[];
    }

    async ping() {
        return this.client.ping();
    }
}

function parse<T>(raw: string | null): T | null {
    if (raw == null) return null;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

import {HttpStatus} from '@nestjs/common';
import {and, eq, sql} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {drizzledb} from '../../database';
import {Bridge} from '../../database/schemas';
import {RedisService} from '../../services/redis/redis.service';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum';
import {Exception} from '../../shared/exceptions/exception';

/** A bridge as its socket's handshake proved it. */
export type TAuthenticatedDevice = {type: 'bridge'; id: string; name: string; organization_id: string};

const DEVICE_TTL = 10 * 60;

const tokenKey = (token: string) => `tokens:device:${createHash('sha256').update(token).digest('hex')}`;
/** Which cached device token a bridge's sockets came in with, so deleting it forgets that at once. */
const bridgeTokenKey = (bridgeId: string) => `bridges:device-token:${bridgeId}`;

/**
 * The bridge a socket's handshake names: `x-device-type: bridge`, `x-organization-id` and
 * `Authorization: <clientId>:<clientSecret>`, read from Redis for ten minutes once checked. Throws `auth.failed` for
 * anything it can't trust.
 */
export async function authenticateDevice(headers: Record<string, unknown> | undefined, redis: RedisService): Promise<TAuthenticatedDevice> {
    if (!headers) throw new Exception('unauthorized', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);

    if (headers['x-device-type'] !== 'bridge') {
        throw new Exception('invalid device type header', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    // There is one organization here: the header only has to be present, as the full API takes it from the row anyway.
    const organizationId = headers['x-organization-id'];
    if (typeof organizationId !== 'string' || !organizationId) {
        throw new Exception('invalid organization id header', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    const [clientId, clientSecret] = credentials(headers['authorization']);
    if (!clientId || !clientSecret) {
        throw new Exception('unauthorized', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    const token = `${clientId}:${clientSecret}`;
    const cached = await redis.get<TAuthenticatedDevice>(tokenKey(token));
    if (cached) return cached;

    const bridge = await findBridge(clientId, clientSecret);
    if (!bridge) throw new Exception('device not found', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);

    const device: TAuthenticatedDevice = {type: 'bridge', id: bridge.id, name: bridge.name, organization_id: organizationId};
    await redis.set(tokenKey(token), device, DEVICE_TTL);
    await redis.set(bridgeTokenKey(bridge.id), tokenKey(token), DEVICE_TTL);
    return device;
}

/** Forgets a deleted bridge's cached token, so its sockets can't come back with it. */
export async function forgetBridgeToken(bridgeId: string, redis: RedisService) {
    const key = await redis.getdel<string>(bridgeTokenKey(bridgeId));
    if (key) await redis.del(key);
}

/** `<clientId>:<clientSecret>` split at its first colon; nulls for anything else. */
export function credentials(raw: unknown): [string | null, string | null] {
    if (typeof raw !== 'string' || raw.length === 0) return [null, null];

    const idx = raw.indexOf(':');
    if (idx <= 0 || idx === raw.length - 1) return [null, null];

    const clientId = raw.slice(0, idx);
    const clientSecret = raw.slice(idx + 1);
    if (!clientSecret || clientSecret === 'undefined' || clientSecret === 'null') return [null, null];

    return [clientId, clientSecret];
}

/**
 * The bridge with these credentials, or null. The secret is stored as a bcrypt hash (pgcrypto's `crypt`), so the one
 * presented is hashed with the stored salt and compared.
 */
export async function findBridge(clientId: string | undefined, clientSecret: string | undefined) {
    if (!clientId || !clientSecret) return null;
    const [bridge] = await drizzledb
        .select({id: Bridge.id, name: Bridge.name})
        .from(Bridge)
        .where(and(
            eq(Bridge.client_id, clientId),
            eq(Bridge.client_secret, sql<string>`crypt(${clientSecret}, ${Bridge.client_secret})`),
        ))
        .limit(1);
    return bridge ?? null;
}

import {HttpStatus} from "@nestjs/common";
import {and, eq, sql} from "drizzle-orm";
import {createHash} from "node:crypto";
import {drizzledb} from "../../database/index.js";
import {Bridge} from "../../database/schemas/index.js";
import {CacheManager} from "../../services/cache/cache-manager.js";
import {ErrorCodes} from "../../shared/enums/ErrorCodes.enum.js";
import {Exception} from "../../shared/exceptions/exception.js";
import {isOrganizationActive} from "../../shared/utils/active-accounts.js";
import {AuthService} from "./auth.service.js";
import {DeviceType, TAuthenticatedDevice, TDeviceType} from "./types/AuthenticatedDevice.type.js";

const DEVICE_TTL = 10 * 60;

/** Which cached device token a bridge's sockets came in with, so deleting it forgets that at once. */
const bridgeTokenKey = (bridgeId: string) => `bridges:device-token:${bridgeId}`;

/**
 * The device a socket's handshake names: `x-device-type`, `x-organization-id` and `Authorization: <clientId>:<clientSecret>`,
 * read from the cache for ten minutes once checked. Throws `auth.failed` for anything it can't trust.
 */
export async function authenticateDevice(headers: Record<string, unknown> | undefined, authCM: CacheManager): Promise<TAuthenticatedDevice> {
    if (!headers) throw new Exception("unauthorized", HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);

    const deviceType = headers['x-device-type'] as TDeviceType;
    if (!DeviceType.includes(deviceType)) {
        throw new Exception("invalid device type header", HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    const organizationId = headers['x-organization-id'];
    if (typeof organizationId !== 'string') {
        throw new Exception("invalid organization id header", HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    const [clientId, clientSecret] = credentials(headers);
    if (!clientId || !clientSecret) {
        throw new Exception("unauthorized", HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    const token = `${clientId}:${clientSecret}`;
    let device = await AuthService.getDeviceTokenFromCache(token, authCM);
    if (!device) {
        try {
            device = await findDevice(deviceType, clientId, clientSecret, organizationId);
        } catch (e: any) {
            if (e instanceof Exception) throw e;
            throw new Exception('the device could not be checked', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
        }

        await AuthService.cacheDeviceToken(token, device, authCM);
        if (deviceType === 'bridge' && device.id) {
            await authCM.set(bridgeTokenKey(device.id), createHash('sha256').update(token).digest('hex'), {ttl: DEVICE_TTL});
        }
    }

    // A device of an organization turned off or being deleted is refused, cached or not
    if (!await isOrganizationActive(device.organization_id ?? organizationId)) {
        throw new Exception("the organization is not active", HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }

    return {...device, type: deviceType} as TAuthenticatedDevice;
}

/** Forgets a deleted bridge's cached token, so its sockets can't come back with it. */
export async function forgetBridgeToken(bridgeId: string, authCM: CacheManager) {
    const hash = await authCM.getdel<string>(bridgeTokenKey(bridgeId));
    if (hash) await authCM.del(`tokens:device:${hash}`);
}

function credentials(headers: Record<string, unknown>): [string | null, string | null] {
    const raw = headers['authorization'];
    if (typeof raw !== 'string' || raw.length === 0) {
        return [null, null];
    }

    const idx = raw.indexOf(':');
    if (idx <= 0 || idx === raw.length - 1) {
        return [null, null];
    }

    const clientId = raw.slice(0, idx);
    const clientSecret = raw.slice(idx + 1);
    if (!clientSecret || clientSecret === 'undefined' || clientSecret === 'null') {
        return [null, null];
    }

    return [clientId, clientSecret];
}

/**
 * The organization always comes from the bridge's own row: `x-organization-id` only has to be present. The bridge's
 * `client_secret` is stored as a bcrypt hash (pgcrypto's `crypt`), so the secret it sends is hashed with the stored salt
 * and compared.
 */
async function findDevice(type: TDeviceType, clientId: string, clientSecret: string, organizationId: string): Promise<{id: string; organization_id: string; name: string}> {
    switch (type) {
        // … (other device types of the CRM omitted)
        case 'bridge': {
            const [device] = await drizzledb
                .select({
                    id: Bridge.id,
                    organization_id: Bridge.organization_id,
                    name: Bridge.name,
                })
                .from(Bridge)
                .where(and(
                    eq(Bridge.client_id, clientId),
                    eq(Bridge.client_secret, sql<string>`crypt(${clientSecret}, client_secret)`),
                ))
                .limit(1);

            if (device) return device;
        }
    }

    throw new Exception("device not found", HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
}

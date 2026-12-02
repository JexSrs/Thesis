import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import {and, count, desc, eq, inArray, lt, ne, sql} from 'drizzle-orm';
import {randomBytes, randomInt} from 'node:crypto';
import {drizzledb} from '../../database';
import {Bridge, File, TBridge} from '../../database/schemas';
import {environment} from '../../environment';
import {RedisService} from '../../services/redis/redis.service';
import {ADMIN_USER_ID, ORGANIZATION_ID} from '../../shared/constants';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum';
import {Exception} from '../../shared/exceptions/exception';
import {forgetBridgeToken} from '../auth/device-auth';
import {freeFolder, overlaps} from '../files/utils/bridge-paths';
import {UsersSocket} from '../users/sockets/users.socket';
import {BridgeCertificates} from './bridge-certificates.service';
import {ClaimDto} from './dto/claim.dto';
import {HeartbeatDto, THeartbeat} from './dto/heartbeat.dto';
import {SyncDto} from './dto/sync.dto';
import {UpdateBridgeDto} from './dto/update-bridge.dto';
import {BridgeCommands} from './sockets/bridge-commands.service';
import {TBridgeSocket} from './sockets/bridge.socket';
import {attribution, chunks, syncPercent, syncRow, TSyncAttribution, UPSERT_CHUNK} from './utils/sync-rows';

type PairPayload = {
    user_id: string;
    expires_at: number;
    code: string;
};

const CONNECTED_WITHIN = 2 * 60 * 1000;
// A heartbeat comes every 30 seconds: five minutes without one is offline, as the portal says it.
export const ONLINE_WITHIN = 5 * 60 * 1000;
const HEARTBEAT_TTL = 60 * 60 * 24;

const heartbeatKey = (id: string) => `bridges:heartbeat:${id}`;
const pairingCodeKey = (code: string) => `bridge:connection:code:${code}`;
const pairingUserKey = (userId: string) => `bridge:connection:user:${userId}`;

/** Letters and digits that can't be mistaken for one another when read aloud or typed. */
const NICE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const niceAlphabet = (length: number) => Array.from({length}, () => NICE_ALPHABET[randomInt(NICE_ALPHABET.length)]).join('');

/** What the API shows of a bridge: never its secret, signing key or certificate key. */
const publicFields = {
    id: Bridge.id,
    name: Bridge.name,
    folder: Bridge.folder,
    subdomain: Bridge.subdomain,
    tls_domain: Bridge.tls_domain,
    tls_fingerprint: Bridge.tls_fingerprint,
    tls_not_after: Bridge.tls_not_after,
    synced_at: Bridge.synced_at,
    sync: Bridge.sync,
    version: Bridge.version,
    created_at: Bridge.created_at,
    updated_at: Bridge.updated_at,
};

@Injectable()
export class BridgesService {
    private readonly logger = new Logger(BridgesService.name);

    constructor(
        private readonly redis: RedisService,
        private readonly certificates: BridgeCertificates,
        private readonly userSocket: UsersSocket,
        private readonly commands: BridgeCommands,
    ) {
    }

    async list() {
        const items = await drizzledb.select(publicFields).from(Bridge).orderBy(desc(Bridge.created_at));
        return {items: await this.populate(items)};
    }

    async get(id: string) {
        const [item] = await drizzledb.select(publicFields).from(Bridge).where(eq(Bridge.id, id));
        if (!item) throw new Exception('bridge not found', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.NOT_FOUND);
        return (await this.populate([item]))[0];
    }

    /** A pairing code for a new bridge, kept in Redis for `BRIDGE_PAIRING_TIMEOUT`; the one still open, when there is one. */
    async create() {
        const existing = await this.redis.get<PairPayload>(pairingUserKey(ADMIN_USER_ID));
        if (existing && existing.expires_at > Date.now()) {
            return {code: existing.code, expires_at: new Date(existing.expires_at).toISOString()};
        }

        const code = niceAlphabet(8).toUpperCase();
        const expiresAt = Date.now() + environment.BRIDGE_PAIRING_TIMEOUT;
        const payload: PairPayload = {user_id: ADMIN_USER_ID, expires_at: expiresAt, code};
        const ttl = Math.ceil(environment.BRIDGE_PAIRING_TIMEOUT / 1000);

        await this.redis.set(pairingUserKey(ADMIN_USER_ID), payload, ttl);
        await this.redis.set(pairingCodeKey(code), payload, ttl);

        return {code, expires_at: new Date(expiresAt).toISOString()};
    }

    /** A bridge trades a pairing code for its row and credentials. The code works once (Redis GETDEL). */
    async claim(body: ClaimDto) {
        const existing = await this.redis.getdel<PairPayload>(pairingCodeKey(body.code));
        if (!existing) {
            throw new Exception('code invalid or expired', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.PAIRING_CODE_INVALID);
        }

        // Code already consumed above; drop the user's open code too (if the insert below fails, a new code is made).
        await this.redis.del(pairingUserKey(existing.user_id));

        const [clientId, clientSecret] = [niceAlphabet(32), niceAlphabet(32)];
        const signingKey = randomBytes(32).toString('hex');
        const name = body.name?.trim() || `Bridge ${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;

        let bridge!: TBridge;
        await drizzledb.transaction(async tx => {
            const taken = await tx.select({folder: Bridge.folder}).from(Bridge);
            [bridge] = await tx.insert(Bridge)
                .values({
                    name,
                    folder: freeFolder(name, folder => taken.some(it => overlaps(it.folder, folder))),
                    client_id: clientId,
                    client_secret: sql`crypt(${clientSecret}, gen_salt('bf', 12))` as unknown as string,
                    signing_key: signingKey,
                })
                .returning();

            [bridge] = await tx.update(Bridge)
                .set({
                    subdomain: bridge.id.replace(/-/g, ''),
                    tls_domain: BridgeCertificates.enabled ? environment.BRIDGE_TLS_DOMAIN : null,
                })
                .where(eq(Bridge.id, bridge.id))
                .returning();
        });

        // Its certificate is issued in the background: that waits up to a minute for DNS, longer than a claim
        // should. The bridge serves plain HTTP until a heartbeat hands the certificate over.
        if (BridgeCertificates.enabled) await this.certificates.start(bridge.id);

        this.userSocket.notifyReload({table: 'bridge.bridge', event: 'created', ids: [bridge.id]});
        this.userSocket.emit('bridge_claimed', {id: bridge.id, name: bridge.name});

        this.logger.log(`bridge claimed: ${bridge.id} (${bridge.name})`);

        return {
            id: bridge.id,
            organizationId: ORGANIZATION_ID,
            allowed_origin: environment.PORTAL_ORIGIN,
            client_id: clientId,
            client_secret: clientSecret,
            signing_key: signingKey,
            subdomain: bridge.subdomain,
            tls_enabled: BridgeCertificates.enabled,
            tls_domain: bridge.tls_domain,
            tls_cert_pem: bridge.tls_cert_pem,
            tls_key_pem: bridge.tls_key_pem,
            tls_fingerprint: bridge.tls_fingerprint,
            tls_not_after: bridge.tls_not_after,
        };
    }

    /** Keeps how the bridge stands in Redis for a day; answers what it needs: origins, signing key, certificate. */
    async heartbeat(body: HeartbeatDto, clientId: string, clientSecret: string) {
        const bridge = await this.getBridge(clientId, clientSecret);

        const {has_signing_key, ...rest} = body;
        const beat: THeartbeat = {...rest, id: bridge.id, last_seen_at: new Date().toISOString()};
        await this.redis.set(heartbeatKey(bridge.id), beat, HEARTBEAT_TTL);

        // Its version goes on the row, and only when it changed: every open list hears of it.
        if (body.version !== bridge.version) {
            await drizzledb.update(Bridge)
                .set({version: body.version, updated_at: sql`${Bridge.updated_at}`})
                .where(eq(Bridge.id, bridge.id));
            this.userSocket.notifyReload({table: 'bridge.bridge', event: 'updated', ids: [bridge.id]});
        }

        const answer: Record<string, unknown> = {
            success: true,
            allowed_origin: environment.PORTAL_ORIGIN,
        };

        if (!has_signing_key) {
            answer.signing_key = bridge.signing_key ?? await this.newSigningKey(bridge.id);
        }

        // The certificate goes only when the bridge's on-disk fingerprint doesn't match the stored one.
        if (bridge.tls_fingerprint && bridge.tls_fingerprint !== body.tls_fingerprint) {
            Object.assign(answer, {
                tls_domain: bridge.tls_domain,
                subdomain: bridge.subdomain,
                tls_cert_pem: bridge.tls_cert_pem,
                tls_key_pem: bridge.tls_key_pem,
                tls_fingerprint: bridge.tls_fingerprint,
                tls_not_after: bridge.tls_not_after,
            });
        }

        return answer;
    }

    /**
     * Mirrors what the bridge found: upserts its files by identity (`(bridge_id, inode)`), so a renamed or moved file
     * keeps its row, and deletes what is gone. All in one transaction, with the bridge's row locked.
     */
    async sync(body: SyncDto, clientId: string, clientSecret: string) {
        const bridge = await this.getBridge(clientId, clientSecret);

        // One row per identity: two paths of one file (a hard link) would make the upsert touch a row twice.
        const files = [...new Map(body.files.map(it => [it.inode, it])).values()];

        const emitSync = (status: 'started' | 'progress' | 'complete', percent: number, extra: object = {}) => this.userSocket.emit('bridge_sync', {
            id: bridge.id,
            mode: body.mode,
            status,
            percent,
            ...extra,
        });

        // Every row this sync writes carries the same time, so the rows of a full sync it didn't write are told apart by it.
        const stamp = new Date();
        const attributions: TSyncAttribution[] = [];
        let upserted = 0;
        let deleted = 0;

        emitSync('started', 0, {total: files.length});
        await drizzledb.transaction(async tx => {
            const [{folder}] = await tx.select({folder: Bridge.folder})
                .from(Bridge)
                .where(eq(Bridge.id, bridge.id))
                .for('update');

            for (const chunk of chunks(files, UPSERT_CHUNK)) {
                const rows = await tx.insert(File)
                    .values(chunk.map(it => syncRow(it, bridge.id, folder, stamp)))
                    .onConflictDoUpdate({
                        target: [File.bridge_id, File.inode],
                        set: {
                            name: sql`excluded.name`,
                            path: sql`excluded.path`,
                            size: sql`excluded.size`,
                            content_type: sql`excluded.content_type`,
                            modified_at: sql`excluded.modified_at`,
                            updated_at: stamp,
                        },
                    })
                    .returning({id: File.id, inode: File.inode, path: File.path, name: File.name});

                attributions.push(...attribution(rows, folder));
                upserted += rows.length;
                emitSync('progress', syncPercent(upserted, files.length), {upserted, total: files.length});
            }

            if (body.mode === 'full' && files.length > 0) {
                const result = await tx.delete(File).where(and(eq(File.bridge_id, bridge.id), lt(File.updated_at, stamp)));
                deleted += result.rowCount ?? 0;
            } else if (body.deleted?.length) {
                for (const part of chunks([...new Set(body.deleted)], UPSERT_CHUNK)) {
                    const result = await tx.delete(File).where(and(eq(File.bridge_id, bridge.id), inArray(File.inode, part)));
                    deleted += result.rowCount ?? 0;
                }
            }

            await tx.update(Bridge)
                .set({
                    synced_at: stamp,
                    sync: {mode: body.mode, upserted, deleted},
                    updated_at: sql`${Bridge.updated_at}`,
                })
                .where(eq(Bridge.id, bridge.id));
        });
        emitSync('complete', 100, {upserted, deleted, total: files.length});
        if (upserted || deleted) this.userSocket.notifyReload({table: 'file.file', event: 'updated', ids: []});

        this.logger.log(`bridge ${bridge.id} synced (${body.mode}): ${upserted} upserted, ${deleted} deleted`);

        return {
            success: true,
            files: attributions,
            upserted,
            deleted,
        };
    }

    /** Renames a bridge. Its folder in Files follows the name, its files with it; nothing changes on its computer. */
    async update(id: string, body: UpdateBridgeDto) {
        let moved = 0;
        await drizzledb.transaction(async tx => {
            const [current] = await tx.select({folder: Bridge.folder, name: Bridge.name}).from(Bridge).where(eq(Bridge.id, id)).for('update');
            if (!current) throw new Exception('bridge not found', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.NOT_FOUND);
            if (current.name === body.name) return;

            const others = await tx.select({folder: Bridge.folder}).from(Bridge).where(ne(Bridge.id, id));
            const folder = freeFolder(body.name, it => others.some(other => overlaps(other.folder, it)));

            await tx.update(Bridge).set({name: body.name, folder}).where(eq(Bridge.id, id));
            if (folder !== current.folder) {
                const rows = await tx.update(File)
                    .set({path: sql`${folder} || substring(${File.path} from char_length(${current.folder}::text) + 1)`})
                    .where(eq(File.bridge_id, id))
                    .returning({id: File.id});
                moved = rows.length;
            }
        });

        this.userSocket.notifyReload([
            {table: 'bridge.bridge', event: 'updated', ids: [id]},
            ...(moved ? [{table: 'file.file' as const, event: 'updated' as const, ids: []}] : []),
        ]);

        return {...await this.get(id), moved};
    }

    /** Starts issuing its certificate again now, rather than after a failure's wait; nothing when it has a good one. */
    async certificate(id: string) {
        if (!BridgeCertificates.enabled) {
            throw new Exception('secure addresses for bridges are not available', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.BRIDGE.ACME_NOT_CONFIGURED);
        }
        await this.get(id);
        await this.certificates.start(id);
        return this.get(id);
    }

    /** Deletes a bridge and, with it, its files' rows (the foreign key cascades). Nothing on its computer changes. */
    async delete(id: string) {
        const [{files}] = await drizzledb.select({files: count()}).from(File).where(eq(File.bridge_id, id));
        const gone = await drizzledb.delete(Bridge).where(eq(Bridge.id, id)).returning({id: Bridge.id});
        if (!gone.length) throw new Exception('bridge not found', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.NOT_FOUND);

        // Its sockets go now, and its cached credentials with them, so it can't come back.
        await forgetBridgeToken(id, this.redis).catch(() => null);
        await this.commands.disconnect(id).catch(() => null);
        await this.redis.del(heartbeatKey(id), `bridges:socket:${id}`);

        this.userSocket.notifyReload([
            {table: 'bridge.bridge', event: 'deleted', ids: [id]},
            ...(files ? [{table: 'file.file' as const, event: 'deleted' as const, ids: []}] : []),
        ]);

        return {deleted: [id], files: Number(files)};
    }

    /** Each bridge's last heartbeat, by id. */
    async heartbeats(ids: string[]) {
        const pings = await this.redis.mget<THeartbeat>(ids.map(heartbeatKey));
        return new Map(pings.map(it => [it.id, it]));
    }

    private async populate<T extends {id: string}>(items: T[]) {
        if (!items.length) return [];
        const ids = items.map(it => it.id);

        const [pings, sockets, synced] = await Promise.all([
            this.heartbeats(ids),
            this.redis.mget<TBridgeSocket>(ids.map(id => `bridges:socket:${id}`)),
            drizzledb.select({bridge_id: File.bridge_id, count: count()}).from(File).where(inArray(File.bridge_id, ids)).groupBy(File.bridge_id),
        ]);
        const certificates = await this.certificates.describe(ids, [...pings.values()]);
        const onlineSince = Date.now() - ONLINE_WITHIN;

        return items.map(item => {
            const ping = pings.get(item.id) ?? null;
            const socket = sockets.find(it => it.id === item.id);
            return {
                ...item,
                online: !!ping && Date.parse(ping.last_seen_at) >= onlineSince,
                last_seen_at: ping?.last_seen_at ?? null,
                connected: !!socket?.socket && Date.now() - Date.parse(socket.last_contact_time) < CONNECTED_WITHIN,
                synced_files: Number(synced.find(it => it.bridge_id === item.id)?.count ?? 0),
                heartbeat: ping,
                certificate: certificates[item.id] ?? null,
            };
        });
    }

    private async newSigningKey(bridgeId: string) {
        const signingKey = randomBytes(32).toString('hex');
        await drizzledb.update(Bridge)
            .set({signing_key: signingKey, updated_at: sql`${Bridge.updated_at}`})
            .where(eq(Bridge.id, bridgeId));
        return signingKey;
    }

    /** The bridge whose `X-Client-Id` and `X-Client-Secret` these are, checked against the bcrypt hash on every call. */
    private async getBridge(clientId: string | undefined, clientSecret: string | undefined) {
        const [bridge] = clientId && clientSecret ? await drizzledb
            .select({
                id: Bridge.id,
                signing_key: Bridge.signing_key,
                tls_domain: Bridge.tls_domain,
                subdomain: Bridge.subdomain,
                tls_cert_pem: Bridge.tls_cert_pem,
                tls_key_pem: Bridge.tls_key_pem,
                tls_fingerprint: Bridge.tls_fingerprint,
                tls_not_after: Bridge.tls_not_after,
                version: Bridge.version,
            })
            .from(Bridge)
            .where(and(
                eq(Bridge.client_id, clientId),
                eq(Bridge.client_secret, sql<string>`crypt(${clientSecret}, ${Bridge.client_secret})`),
            )) : [];

        if (!bridge) throw new Exception('bridge not found', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.NOT_FOUND);
        return bridge;
    }
}

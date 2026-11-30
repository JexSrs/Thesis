import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import {and, count, eq, gte, inArray, isNull, lt, lte, sql} from 'drizzle-orm';
import {PgSelect} from 'drizzle-orm/pg-core';
import {DateTime} from 'luxon';
import {randomBytes} from 'node:crypto';
import {drizzledb} from '../../database/index.js';
import {Bridge, File, TBridge} from '../../database/schemas/index.js';
import {environment} from '../../environment.js';
import {ABACService} from "../../services/authz/abac.service.js";
import {CacheManager} from '../../services/cache/cache-manager.js';
import {InjectCache} from '../../services/cache/other/cache-inject.js';
import {CacheDB} from '../../services/cache/other/CacheDB.js';
import {OpenSearchService} from "../../services/opensearch/opensearch.service.js";
import {paginate} from "../../services/opensearch/paginate.js";
import {OpenSearchTransform} from "../../services/opensearch/utils.js";
import {ApplyPolicy} from '../auth/enums/ApplyPolicy.enum.js';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum.js';
import {Exception} from '../../shared/exceptions/exception.js';
import {assignCommonUpdateColumns, getDistributions, getNotes, getProfiles, getTags, getUserJoins, replaceUserIds, updateRecordLinks, deleteRelatedRows} from "../../shared/utils/database.js";
import {recordStatistics, recordStatisticsConditions} from '../../shared/utils/statistics.js';
import {niceAlphabet} from '../../shared/utils/strings.js';
import {TAuthenticatedUser} from "../auth/types/AuthenticatedUser.type.js";
import {Billing} from "../billing/billing.service.js";
import {FilesService} from '../files/files.service.js';
import {computerPath, filesPlace, freeFolder, overlaps, reserved} from '../files/utils/bridge-paths.js';
import {UsersSocket} from '../users/sockets/users.socket.js';
import {forgetBridgeToken} from '../auth/device-auth.js';
import {BridgeCommands} from './sockets/bridge-commands.service.js';
import {BridgeCertificates} from './bridge-certificates.service.js';
import {ClaimDto} from './dto/claim.dto.js';
import {CreateBridgeDto} from "./dto/create-bridge.dto.js";
import {HeartbeatDto} from './dto/heartbeat.dto.js';
import {SearchBridgesDto} from './dto/search-bridges.dto.js';
import {StatisticsBridgesDto} from './dto/statistics-bridges.dto.js';
import {SyncDto} from './dto/sync.dto.js';
import {UpdateBridgeDto} from "./dto/update-bridge.dto.js";
import {paginateBridges} from "./pagination/paginateBridges.js";
import {TBridgeSocket} from './sockets/bridge.socket.js';
import {BridgeTransformer} from "./transformers/bridge.transformer.js";

type PairPayload = {
    organization_id: string,
    profile_id: string,
    /** Whose `/users` sockets hear of the claim: they are keyed by user id. Missing from codes opened before it was kept. */
    user_id?: string,
    expires_at: number,
    code: string,
};

const UPSERT_CHUNK = 1000;
const CONNECTED_WITHIN = 2 * 60 * 1000;
// A heartbeat comes every 30 seconds: five minutes without one is offline, as the portal says it.
const ONLINE_WITHIN = 5 * 60 * 1000;
const CERTIFICATE_EXPIRING_WITHIN = 14 * 24 * 3600 * 1000;

@Injectable()
export class BridgesService {
    private readonly logger = new Logger(BridgesService.name);

    constructor(
        private readonly filesService: FilesService,
        @InjectCache(CacheDB.HEALTH) private healthCM: CacheManager,
        @InjectCache(CacheDB.ORGANIZATIONS) private organizationsCM: CacheManager,
        @InjectCache(CacheDB.AUTH) private authCM: CacheManager,
        private readonly certificates: BridgeCertificates,
        private readonly userSocket: UsersSocket,
        private readonly commands: BridgeCommands,
    ) {
    }

    async paginate(params: SearchBridgesDto, user: TAuthenticatedUser) {
        if (params.owner_id) params.owner_id = await getProfiles(params.owner_id, user.organizationId!);
        if (params.created_by_id) params.created_by_id = await getProfiles(params.created_by_id, user.organizationId!);
        if (params.updated_by_id) params.updated_by_id = await getProfiles(params.updated_by_id, user.organizationId!);

        // Online lives in the cache: the bridges it allows are paged through with everything else.
        const live = await this.liveIds(params, user.organizationId!);
        if (live && !live.length) return {items: [], current_cursor: null, next_cursor: null};

        const result = await paginate('bridge.bridge', params, user, (p, u, ids) => paginateBridges(p, u, ids ?? live), {
            ids: live,
            organization_id: user.organizationId!,
            owner_id: params.owner_id,
            created_by_id: params.created_by_id,
            updated_by_id: params.updated_by_id,

            created_at: params.created_at,
            updated_at: params.updated_at,
        });

        await this.populateItems(result.items, user);

        return result;
    }

    /** `countFiles`: whether the member may read files, which are then counted through their own access rules. */
    async statistics(params: StatisticsBridgesDto, user: TAuthenticatedUser, countFiles: boolean) {
        const countQuery = drizzledb
            .select({
                count: count()
            })
            .from(Bridge)
            .where(and(
                eq(Bridge.organization_id, user.organizationId!),

                params.timeframe?.[0] ? gte(Bridge.created_at, params.timeframe?.[0]) : undefined,
                params.timeframe?.[1] ? lte(Bridge.created_at, params.timeframe?.[1]) : undefined,
            ))
            .$dynamic();

        ABACService.inject(user, Bridge, countQuery, 'READ');

        const distributionCountQuery = getDistributions(params.default_timeframe, Bridge, Bridge.created_at, query => {
            query.where(and(
                eq(Bridge.organization_id, user.organizationId!),
            ))

            ABACService.inject(user, Bridge, query, 'READ');
        });

        const live = await this.liveIds(params, user.organizationId!);
        const conditions = [
            eq(Bridge.organization_id, user.organizationId!),
            ...await recordStatisticsConditions(Bridge, params, user),
            live ? (live.length ? inArray(Bridge.id, live) : sql`false`) : undefined,
        ];
        const prepare = (query: PgSelect) => ABACService.inject(user, Bridge, query, 'READ');

        const readable = drizzledb.select({id: Bridge.id}).from(Bridge).where(and(...conditions)).$dynamic();
        prepare(readable);

        const [count_total, count_distribution, statistics, ids] = await Promise.all([
            countQuery,
            distributionCountQuery,
            recordStatistics({table: Bridge, timeframe: params.default_timeframe, conditions, prepare}),
            readable.then(rows => [...new Set(rows.map(it => it.id))]),
        ]);

        const [health, files] = await Promise.all([
            this.healthStatistics(ids),
            countFiles ? this.fileStatistics(ids, params.default_timeframe, user) : undefined,
        ]);

        // Online and sync errors are as of now: the same for all time and the period.
        return {
            count_total,
            count_distribution,
            ...statistics,
            totals: {...statistics.totals, ...health.totals, ...files?.totals},
            period: {...statistics.period, ...health.totals, ...files?.period},
            breakdowns: {
                ...statistics.breakdowns,
                version: health.versions,
                by_system: health.systems,
                certificates: health.certificates,
            },
        };
    }

    async get(ids: string[], user: TAuthenticatedUser) {
        const {owner_select, creator_select, editor_select, applyUserJoins} = getUserJoins(Bridge);

        const query = drizzledb
            .select({
                bridge: {
                    id: Bridge.id,
                    organization_id: Bridge.organization_id,
                    name: Bridge.name,
                    description: Bridge.description,
                    custom_key: Bridge.custom_key,
                    folder: Bridge.folder,
                    synced_at: Bridge.synced_at,
                    sync: Bridge.sync,
                    version: Bridge.version,
                    created_at: Bridge.created_at,
                    updated_at: Bridge.updated_at,
                    created_by_id: Bridge.created_by_id,
                    updated_by_id: Bridge.updated_by_id,

                    abac: Bridge.abac,
                    owner_id: Bridge.owner_id,

                    ui: Bridge.ui,
                    metadata: Bridge.metadata,
                },
                owner: owner_select,
                created_by: creator_select,
                updated_by: editor_select,
            })
            .from(Bridge)
            .where(inArray(Bridge.id, ids))
            .$dynamic();

        applyUserJoins(query);

        const items = (await query).map(it => ({
            ...it.bridge,
            abac: it.bridge.owner_id === user.profileId ? it.bridge.abac : undefined,
            owner: it.owner,
            created_by: it.created_by,
            updated_by: it.updated_by,
        }));

        await this.populateItems(items, user);

        return {items};
    }

    async create(body: CreateBridgeDto, user: TAuthenticatedUser) {
        const existing = await this.organizationsCM.get(`bridge:connection:user:${user.profileId}`);
        if (existing) return existing;

        const code = niceAlphabet(8).toUpperCase();
        const expiresAt = DateTime.now().plus({seconds: environment.BRIDGE_PAIRING_TIMEOUT / 1000});

        const payload: PairPayload = {
            organization_id: user.organizationId!,
            profile_id: user.profileId!,
            user_id: user.id,
            expires_at: expiresAt.toMillis(),
            code,
        };

        await this.organizationsCM.set(`bridge:connection:user:${user.profileId}`, payload, {ttl: environment.BRIDGE_PAIRING_TIMEOUT});
        await this.organizationsCM.set(`bridge:connection:code:${code}`, payload, {ttl: environment.BRIDGE_PAIRING_TIMEOUT});

        return {
            code,
            expires_at: expiresAt.toJSDate().toISOString(),
        };
    }

    async claim(body: ClaimDto) {
        const existing = await this.organizationsCM.getdel<PairPayload>(`bridge:connection:code:${body.code}`);
        if (!existing) {
            throw new Exception('code invalid or expired', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.PAIRING_CODE_INVALID);
        }

        // Code already consumed above; drop the user pairing too (if the insert below fails, the user regenerates).
        await this.organizationsCM.del(`bridge:connection:user:${existing.profile_id}`);

        const abac = await ABACService.getDefaultResourceAttributes(Bridge, existing.organization_id);

        const [clientId, clientSecret] = [niceAlphabet(32), niceAlphabet(32)];
        const signingKey = randomBytes(32).toString('hex');
        const name = body.name ?? `Bridge ${DateTime.now().toFormat('yyyyLLdd-HHmmss')}`;
        const folder = await this.defaultFolder(existing.organization_id, name);

        let bridge!: TBridge;
        await drizzledb.transaction(async tx => {
            [bridge] = await tx.insert(Bridge)
                .values({
                    organization_id: existing.organization_id,
                    name,
                    folder,
                    client_id: clientId,
                    client_secret: sql`crypt(${clientSecret}, gen_salt('bf', 12))` as unknown as string,
                    signing_key: signingKey,

                    created_by_id: existing.profile_id,
                    updated_by_id: existing.profile_id,
                    abac: abac,
                    owner_id: existing.profile_id,
                    ui: {},
                    metadata: {},
                })
                .returning();

            const withinQuota = await Billing.changeGlobalQuota({
                type: 'organization.organization',
                target: existing.organization_id,
                quota: 'bridges',
                by: 1,
                refusable: true
            }, tx);
            if (!withinQuota) {
                throw new Exception('bridges quota exceeded', HttpStatus.CONFLICT, ErrorCodes.AUTH.INSUFFICIENT_QUOTA);
            }
        });

        // Its certificate is issued in the background: that waits up to a minute for DNS, longer than a claim
        // should. The bridge serves plain HTTP until a heartbeat hands the certificate over.
        if (BridgeCertificates.enabled) {
            [bridge] = await drizzledb.update(Bridge)
                .set({
                    tls_domain: environment.BRIDGE_TLS_DOMAIN,
                    subdomain: bridge.id.replace(/-/g, ''),
                })
                .where(eq(Bridge.id, bridge.id))
                .returning();
            await this.certificates.start(bridge.id);
        }

        OpenSearchService.upsert('bridge.bridge', OpenSearchTransform(bridge, BridgeTransformer));

        // A claim is no member's request, so nothing announces it on the way out: every open list hears of it here,
        // and whoever opened the code by `bridge_claimed`.
        await this.userSocket.notifyReload({
            table: 'bridge.bridge',
            event: 'created',
            target: 'organization',
            ids: [bridge.id],
        }, bridge.organization_id);
        if (existing.user_id) {
            await this.userSocket.emit('bridge_claimed', {
                id: bridge.id,
                name: bridge.name,
            }, bridge.organization_id, existing.user_id);
        }

        this.logger.log(`bridge claimed: ${bridge.id} org ${bridge.organization_id}`);

        return {
            id: bridge.id,
            organizationId: bridge.organization_id,
            allowed_origin: [environment.FRONT_URL, environment.FRONT_URL_MINI].filter(Boolean),
            client_id: clientId,
            client_secret: clientSecret,
            signing_key: signingKey,
            subdomain: bridge.subdomain,
            tls_enabled: environment.BRIDGE_TLS_ENABLED,
            tls_domain: bridge.tls_domain,
            tls_cert_pem: bridge.tls_cert_pem,
            tls_key_pem: bridge.tls_key_pem,
            tls_fingerprint: bridge.tls_fingerprint,
            tls_not_after: bridge.tls_not_after,
        };
    }

    async heartbeat(body: HeartbeatDto, clientId: string, clientSecret: string) {
        const bridge = await this.getBridge(clientId, clientSecret);

        const {has_signing_key, ...beat} = body;
        beat.id = bridge.id;
        beat.last_seen_at = DateTime.now().toJSDate().toISOString();
        await this.healthCM.set(`bridges:heartbeat:${bridge.id}`, beat, {ttl: 60 * 60 * 24});

        // Its version goes on the row, and only when it changed: every open list hears of it.
        if (body.version !== bridge.version) {
            await drizzledb.update(Bridge)
                .set({version: body.version, updated_at: sql`${Bridge.updated_at}`})
                .where(eq(Bridge.id, bridge.id));
            await this.userSocket.notifyReload({table: 'bridge.bridge', event: 'updated', target: 'organization', ids: [bridge.id]}, bridge.organization_id)
                .catch(e => this.logger.error(`could not announce bridge ${bridge.id}`, (e as Error)?.stack));
        }

        const answer: Record<string, unknown> = {
            success: true,
            allowed_origin: [environment.FRONT_URL, environment.FRONT_URL_MINI].filter(Boolean),
        };

        if (!has_signing_key) {
            answer.signing_key = bridge.signing_key ?? await this.newSigningKey(bridge.id);
        }

        // only ship the cert payload when the bridge's on-disk fingerprint doesn't match the stored one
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

    async sync(body: SyncDto, clientId: string, clientSecret: string) {
        const bridge = await this.getBridge(clientId, clientSecret);

        const available = await Billing.getAvailable({type: 'organization.organization', target: bridge.organization_id});
        await Billing.hasPerk(['bridges', 'files'], ApplyPolicy.EVERY, available);

        const emitSync = (status: 'started' | 'progress' | 'complete', percent: number, extra: object = {}) => this.userSocket.emit('bridge_sync', {
            id: bridge.id,
            organization_id: bridge.organization_id,
            mode: body.mode,
            status,
            percent,
            ...extra,
        }, bridge.organization_id).catch(() => null);

        const abac = await ABACService.getDefaultResourceAttributes(File, bridge.organization_id);

        // Every row this sync writes carries the same time, so the rows of a full sync it didn't write are told apart by it.
        const stamp = new Date();
        const attribution: {path: string; deviceFileIno: string; fileId: string}[] = [];
        let c_upserted: number = 0;
        let c_deleted: number = 0;

        emitSync('started', 0, {total: body.files.length});
        await drizzledb.transaction(async tx => {
            const [{folder, owner_id}] = await tx.select({folder: Bridge.folder, owner_id: Bridge.owner_id})
                .from(Bridge)
                .where(eq(Bridge.id, bridge.id))
                .for('update');

            const filesCount = async () => Number((await tx.select({count: count()}).from(File).where(eq(File.organization_id, bridge.organization_id)))[0].count);
            const filesBefore = await filesCount();

            for (let i = 0; i < body.files.length; i += UPSERT_CHUNK) {
                const chunk = body.files.slice(i, i + UPSERT_CHUNK);

                const rows = await tx.insert(File)
                    .values(chunk.map(it => {
                        const place = filesPlace(it.path, folder);
                        return {
                            organization_id: bridge.organization_id,
                            bridge_id: bridge.id,
                            inode: it.inode,

                            name: place.name,
                            size: it.size,
                            content_type: it.content_type,
                            path: place.path,
                            sha256: '',

                            needs_size_calculation: false,
                            updated_at: stamp,

                            abac,
                            owner_id,

                            ui: {},
                            metadata: {},
                        };
                    }))
                    .onConflictDoUpdate({
                        target: [File.inode, File.bridge_id],
                        set: {
                            name: sql`EXCLUDED.name`,
                            size: sql`EXCLUDED.size`,
                            content_type: sql`EXCLUDED.content_type`,
                            path: sql`EXCLUDED.path`,
                            updated_at: stamp,
                        }
                    })
                    .returning({id: File.id, inode: File.inode, path: File.path, name: File.name});

                for (const row of rows) {
                    attribution.push({path: computerPath(row.path, row.name, folder), deviceFileIno: row.inode!, fileId: row.id});
                }
                c_upserted += rows.length;

                emitSync('progress', Math.min(95, Math.round((c_upserted / body.files.length) * 95)), {upserted: c_upserted, total: body.files.length});
            }

            const gone = async (condition: ReturnType<typeof and>) => {
                // What hangs on them first, chosen by the same predicate rather than by ids read
                // back from the delete: a full sync can drop as many files as the bridge holds.
                await deleteRelatedRows('file.file', tx.select({id: File.id}).from(File).where(condition), tx);
                const result = await tx.delete(File).where(condition);
                c_deleted += result.rowCount ?? result.rows.length;
            };

            if (body.mode === 'full' && body.files.length > 0) {
                await gone(and(eq(File.bridge_id, bridge.id), lt(File.updated_at, stamp)));
            } else if (body.deleted?.length) {
                const deleted = [...new Set(body.deleted)];
                for (let i = 0; i < deleted.length; i += UPSERT_CHUNK) {
                    await gone(and(eq(File.bridge_id, bridge.id), inArray(File.inode, deleted.slice(i, i + UPSERT_CHUNK))));
                }
            }

            // Override quota
            const totalFiles = await filesCount();
            const withinQuota = await Billing.changeGlobalQuota({
                type: 'organization.organization',
                target: bridge.organization_id,
                quota: 'files',
                by: totalFiles,
                override: true,
                refusable: true
            }, tx);
            if (!withinQuota && totalFiles > filesBefore) {
                throw new Exception('files quota exceeded', HttpStatus.CONFLICT, ErrorCodes.AUTH.INSUFFICIENT_QUOTA);
            }

            await tx.update(Bridge)
                .set({
                    synced_at: stamp,
                    sync: {mode: body.mode, upserted: c_upserted, deleted: c_deleted},
                    updated_at: sql`${Bridge.updated_at}`,
                })
                .where(eq(Bridge.id, bridge.id));
        });
        emitSync('complete', 100, {upserted: c_upserted, deleted: c_deleted, total: body.files.length});

        return {
            success: true,
            files: attribution,
            upserted: c_upserted,
            deleted: c_deleted,
        };
    }

    async update(id: string, body: UpdateBridgeDto, user: TAuthenticatedUser) {
        const bridges = body.folder ? await this.filesService.bridgeFolders(user) : [];
        const current = bridges.find(it => it.id === id);
        const moving = !!current && body.folder != null && body.folder !== current.folder;
        if (moving && (reserved(body.folder!) || bridges.some(it => it.id !== id && overlaps(it.folder, body.folder!)) || await this.filesService.holdsUploads(body.folder!, user))) {
            throw new Exception('another bridge or uploaded files are in that folder', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.FOLDER_TAKEN);
        }

        let result: TBridge;
        let moved: string[] = [];
        await drizzledb.transaction(async tx => {
            if (moving) moved = await this.filesService.moveBridgeFolder(current!, body.folder!, user, tx);

            [result] = await tx.update(Bridge)
                .set({
                    ...assignCommonUpdateColumns(Bridge, body, user),

                    name: body.name,
                    description: body.description,
                })
                .where(eq(Bridge.id, id))
                .returning();

            await updateRecordLinks('bridge.bridge', result.id, body, user, tx);
        });

        OpenSearchService.upsert('bridge.bridge', OpenSearchTransform(result!, BridgeTransformer));

        const {items: [item]} = await this.get([id], user);
        return {...item, moved};
    }

    /** Starts issuing its certificate again now, rather than after a failure's wait; nothing when it has a good one. */
    async certificate(id: string, user: TAuthenticatedUser) {
        if (!BridgeCertificates.enabled) {
            throw new Exception('secure addresses for bridges are not available', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.BRIDGE.ACME_NOT_CONFIGURED);
        }

        await this.certificates.start(id);

        const {items: [item]} = await this.get([id], user);
        return item;
    }

    async delete(ids: string[], user: TAuthenticatedUser) {
        await drizzledb.transaction(async tx => {
            const theirs = inArray(File.bridge_id, ids);
            const [{count: files}] = await tx.select({count: count()}).from(File).where(theirs);

            // Their files go with them (the foreign key cascades), and what hangs on those first.
            await deleteRelatedRows('file.file', tx.select({id: File.id}).from(File).where(theirs), tx);
            await tx.delete(Bridge).where(inArray(Bridge.id, ids));

            await deleteRelatedRows('bridge.bridge', ids, tx);

            await Billing.changeGlobalQuota({
                ...user.target,
                quota: 'bridges',
                by: -ids.length
            }, tx);

            await Billing.changeGlobalQuota({
                ...user.target,
                quota: 'files',
                by: -Number(files)
            }, tx);
        });

        OpenSearchService.delete('bridge.bridge', 'id', ids);
        OpenSearchService.delete('file.file', 'bridge_id', ids);

        // Their sockets go now, and their cached credentials with them, so they can't come back.
        for (const id of ids) {
            await forgetBridgeToken(id, this.authCM).catch(() => null);
            await this.commands.disconnect(id).catch(() => null);
        }
    }

    private async populateItems(items: any[], user: TAuthenticatedUser) {
        if (!items.length) return;

        // … (the record's attached uploaded files, common to every CRM record, omitted)
        await Promise.all([
            getTags(items, user),
            getNotes(items, user),
        ]);

        // Replace user profile IDs with user IDs
        replaceUserIds(items);

        const ids = items.map(it => it.id);

        const [pings, sockets, synced] = await Promise.all([
            this.healthCM.mGet<HeartbeatDto>(ids.map(id => `bridges:heartbeat:${id}`)),
            this.healthCM.mGet<TBridgeSocket>(ids.map(id => `bridges:socket:${id}`)),
            drizzledb.select({bridge_id: File.bridge_id, count: count()}).from(File).where(inArray(File.bridge_id, ids)).groupBy(File.bridge_id),
        ]);
        const certificates = await this.certificates.describe(ids, pings);
        for (const item of items) {
            const ping = pings.find(it => it.id === item.id);
            if (ping) item.heartbeat = ping;

            const socket = sockets.find(it => it.id === item.id);
            item.connected = !!socket?.socket && Date.now() - Date.parse(socket.last_contact_time) < CONNECTED_WITHIN;
            item.synced_files = Number(synced.find(it => it.bridge_id === item.id)?.count ?? 0);
            item.certificate = certificates[item.id] ?? null;
        }
    }

    /** `/<name>/` in Files, or `/<name> 2/`… when another bridge or uploaded files hold it. */
    private async defaultFolder(organizationId: string, name: string) {
        const [bridges, uploads] = await Promise.all([
            drizzledb.select({folder: Bridge.folder}).from(Bridge).where(eq(Bridge.organization_id, organizationId)),
            drizzledb.selectDistinct({top: sql<string>`split_part(${File.path}, '/', 2)`})
                .from(File)
                .where(and(eq(File.organization_id, organizationId), isNull(File.bridge_id))),
        ]);
        const tops = new Set(uploads.map(it => it.top));

        return freeFolder(name, folder => reserved(folder) || bridges.some(it => overlaps(it.folder, folder)) || tops.has(folder.slice(1, -1)));
    }

    private async newSigningKey(bridgeId: string) {
        const signingKey = randomBytes(32).toString('hex');
        await drizzledb.update(Bridge)
            .set({signing_key: signingKey, updated_at: sql`${Bridge.updated_at}`})
            .where(eq(Bridge.id, bridgeId));
        return signingKey;
    }

    private async getBridge(clientId: string, clientSecret: string) {
        const [bridge] = await drizzledb
            .select({
                id: Bridge.id,
                organization_id: Bridge.organization_id,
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
                eq(Bridge.client_secret, sql<string>`crypt(${clientSecret}, client_secret)`),
            ));

        if (!bridge) {
            throw new Exception('bridge not found', HttpStatus.NOT_FOUND, ErrorCodes.BRIDGE.NOT_FOUND);
        }

        return bridge;
    }

    private async healthStatistics(ids: string[]) {
        const pings = await this.healthCM.mGet<HeartbeatDto>(ids.map(id => `bridges:heartbeat:${id}`));
        const onlineSince = Date.now() - ONLINE_WITHIN;
        const versions = new Map<string, number>();
        for (const ping of pings) versions.set(ping.version, (versions.get(ping.version) ?? 0) + 1);
        const online = pings.filter(it => it.last_seen_at && Date.parse(it.last_seen_at) >= onlineSince).length;
        const certificates = await this.certificates.describe(ids, pings);

        return {
            totals: {
                online,
                offline: ids.length - online,
                sync_errors: pings.filter(it => it.sync_error).length,
            },
            versions: [...versions].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([key, count]) => ({key, count})),
            systems: tally(pings.filter(it => it.os).map(it => it.arch ? `${it.os}/${it.arch}` : it.os!)),
            certificates: tally(Object.values(certificates).map(it => {
                if (it.status !== 'issued') return it.status;
                if (it.error) return 'failed';
                return it.not_after && new Date(it.not_after).getTime() < Date.now() + CERTIFICATE_EXPIRING_WITHIN ? 'expiring' : 'issued';
            })),
        };
    }

    /**
     * The organization's bridges that pass the `online` filter (heard from in the last five minutes), or undefined when
     * it isn't set. It lives in the cache, not a column, so it becomes the ids it allows, which the list's SQL pages
     * through with the rest (and a search's index narrows to). An organization has few bridges (its plan's quota), so
     * reading them all is cheap.
     */
    private async liveIds(params: {online?: boolean}, organizationId: string) {
        if (params.online === undefined) return undefined;
        const all = (await drizzledb.select({id: Bridge.id}).from(Bridge).where(eq(Bridge.organization_id, organizationId))).map(it => it.id);
        if (!all.length) return [];

        const pings = await this.healthCM.mGet<HeartbeatDto>(all.map(id => `bridges:heartbeat:${id}`));
        const since = Date.now() - ONLINE_WITHIN;
        const online = new Set(pings.filter(it => it.id && it.last_seen_at && Date.parse(it.last_seen_at) >= since).map(it => it.id!));

        return all.filter(id => online.has(id) === params.online);
    }

    /** What the bridges synced, for all time and what the period added. */
    private async fileStatistics(bridgeIds: string[], timeframe: {min: Date; max: Date}, user: TAuthenticatedUser) {
        const none = {files: 0, files_size: 0};
        if (!bridgeIds.length) return {totals: none, period: none};

        // ABAC's IAM join may match several grants per file: the files are told apart before they are summed.
        const readable = drizzledb
            .select({id: File.id})
            .from(File)
            .where(and(eq(File.organization_id, user.organizationId!), inArray(File.bridge_id, bridgeIds)))
            .$dynamic();
        ABACService.inject(user, File, readable, 'READ');

        const inPeriod = sql`${File.created_at} >= ${timeframe.min} and ${File.created_at} <= ${timeframe.max}`;
        const [row] = await drizzledb
            .select({
                files: count(),
                files_size: sql<number>`coalesce(sum(${File.size}), 0)`,
                period_files: sql<number>`count(*) filter (where ${inPeriod})`,
                period_files_size: sql<number>`coalesce(sum(${File.size}) filter (where ${inPeriod}), 0)`,
            })
            .from(File)
            .where(inArray(File.id, readable));
        return {
            totals: {files: Number(row?.files ?? 0), files_size: Number(row?.files_size ?? 0)},
            period: {files: Number(row?.period_files ?? 0), files_size: Number(row?.period_files_size ?? 0)},
        };
    }
}

/** How many of each value, largest first; none is a value of its own. */
function tally(values: (string | null)[]) {
    const counts = new Map<string | null, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([key, count]) => ({key, count}));
}

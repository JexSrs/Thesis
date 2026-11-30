import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import {AuthzService} from "../../services/authz/authz.service.js";
import {and, count, eq, inArray, isNull, like, sql} from 'drizzle-orm';
import {drizzledb} from '../../database/index.js';
import {Bridge, File, TFile} from "../../database/schemas/index.js";
import {ABACService} from "../../services/authz/abac.service.js";
import {OpenSearchService} from "../../services/opensearch/opensearch.service.js";
import {paginate} from '../../services/opensearch/paginate.js';
import {OpenSearchTransform} from "../../services/opensearch/utils.js";
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum.js';
import {Exception} from '../../shared/exceptions/exception.js';
import {addFileResources, assignCommonUpdateColumns, getNotes, getProfiles, getTags, getUserJoins, removeFileResources, replaceUserIds, updateRecordLinks, deleteRelatedRows} from "../../shared/utils/database.js";
import {TAuthenticatedUser} from '../auth/types/AuthenticatedUser.type.js';
import {Billing} from "../billing/billing.service.js";
import {SearchFilesDto} from './dto/search-files.dto.js';
import {UpdateFileDto} from "./dto/update-file.dto.js";
import {UpdateFolderDto} from "./dto/update-folder.dto.js";
import {DeleteFolderDto} from "./dto/delete-folder.dto.js";
import {paginateFiles} from './pagination/paginateFiles.js';
import {fileListConditions, hasFileListFilters} from './utils/file-filters.js';
import {FileTransformer} from "./transformers/file.transformer.js";
import {CacheManager} from '../../services/cache/cache-manager.js';
import {InjectCache} from '../../services/cache/other/cache-inject.js';
import {CacheDB} from '../../services/cache/other/CacheDB.js';
import {TTransaction} from '../../shared/decorators/transaction.decorator.js';
import crypto from 'node:crypto';
import {HeartbeatDto} from '../bridges/dto/heartbeat.dto.js';
import {BridgeCommands, TBridgeItemResult} from '../bridges/sockets/bridge-commands.service.js';
import {Permissions} from '../../shared/enums/permissions.enum.js';
import {groupBy} from '../../shared/utils/objects.js';
import {unique} from '../../shared/utils/arrays.js';
import {bridgeHolding, bridgesUnder, computerFolder, computerPath, isSyncedFolder, overlaps, reserved, syncedFolder, TBridgeFolder} from './utils/bridge-paths.js';

const FOLDER_BATCH = 1000;
const MAX_PATH = 1020;
// The most ids a search is narrowed to in OpenSearch (its `terms` take up to 65,536).
const SEARCH_IDS = 10000;

/**
 * Files: uploaded ones and the ones bridges mirror (`bridge_id`, `inode`), in the same table. A bridge's file lives on
 * its computer: its link is signed for the bridge's local address (`signBridgeUrl`), and moving, renaming or deleting it
 * is a command the bridge runs before the row changes (`placeFile`, `moveOnBridge`, `deleteOnBridges`).
 */
@Injectable()
export class FilesService {
    private readonly logger = new Logger(FilesService.name);

    constructor(
        // … (the storage buckets' service, for uploaded files, omitted)
        private readonly authzService: AuthzService,
        private readonly commands: BridgeCommands,
        @InjectCache(CacheDB.HEALTH) private healthCM: CacheManager,
    ) {
    }

    async paginate(params: SearchFilesDto, user: TAuthenticatedUser) {
        if (params.owner_id) params.owner_id = await getProfiles(params.owner_id, user.organizationId!)
        if (params.created_by_id) params.created_by_id = await getProfiles(params.created_by_id, user.organizationId!)
        if (params.updated_by_id) params.updated_by_id = await getProfiles(params.updated_by_id, user.organizationId!)

        // A search ranks a page of hits in OpenSearch before Postgres applies the rest of the filters, so the list's own
        // filters (kind, size, linked), which the index doesn't hold, would leave pages empty while more matches remain:
        // they are turned into the ids they allow. Past SEARCH_IDS of them, Postgres filters each page as it comes.
        let fileIds: string[] | undefined;
        if (params.query && hasFileListFilters(params)) {
            const allowed = (await drizzledb.select({id: File.id}).from(File).where(and(
                eq(File.organization_id, user.organizationId!),
                ...fileListConditions(params),
            )).limit(SEARCH_IDS + 1)).map(it => it.id);
            if (!allowed.length) return {items: [], current_cursor: null, next_cursor: null};
            if (allowed.length <= SEARCH_IDS) fileIds = allowed;
        }

        const result = await paginate('file.file', params, user, paginateFiles, {
            organization_id: user.organizationId!,
            owner_id: params.owner_id,
            created_by_id: params.created_by_id,
            updated_by_id: params.updated_by_id,
            created_at: params.created_at,
            updated_at: params.updated_at,

            filters: {
                id: fileIds,
                bridge_id: params.bridge_id,
                sha256: params.sha256,
                inode: params.inode,
            }
        });

        await this.populateItems(result.items, user);

        if (params.path) {
            const bridges = await this.bridgeFolders(user);
            const mark = (folder: string) => {
                const bridge = bridgeHolding(folder, bridges);
                return bridge ? {id: bridge.id, name: bridge.name, folder: bridge.folder} : null;
            };
            const page = result as typeof result & {bridge?: ReturnType<typeof mark>; subfolders?: {directory: string; count: number; bridge?: ReturnType<typeof mark>}[]};
            page.bridge = mark(params.path);
            if (page.subfolders) {
                // A bridge's folder shows while it syncs a folder, from its heartbeat, before they hold a file; a bridge
                // that syncs none yet has nothing here, though its folder stays its own. Its files show it anyway, as
                // every folder holding files does.
                const path = params.path;
                const add = (directory: string) => {
                    if (!page.subfolders!.some(it => it.directory === directory)) page.subfolders!.push({directory, count: 0});
                };
                const under = bridges.filter(it => it.folder.startsWith(path));
                const beats = new Map((await this.healthCM.mGet<HeartbeatDto>(under.map(it => `bridges:heartbeat:${it.id}`))).filter(Boolean).map(it => [it.id, it]));
                for (const bridge of under) {
                    const folders = beats.get(bridge.id)?.folders ?? [];
                    if (!folders.length) continue;
                    if (bridge.folder !== path) add(`${path}${bridge.folder.slice(path.length).split('/')[0]}`);
                    else for (const folder of folders) add(`${path}${folder.name}`);
                }
            }
            for (const subfolder of page.subfolders ?? []) subfolder.bridge = mark(`${subfolder.directory}/`);
        }

        return result;
    }

    /** Uploads stay out of a bridge's folder, which holds only what is on its computer. */
    async assertOutsideBridges(path: string, user: TAuthenticatedUser) {
        if (bridgeHolding(path, await this.bridgeFolders(user))) throw new Exception('files uploaded here stay out of a bridge\'s folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);
    }

    // … (storage, statistics, uploads, signed uploads and downloads of uploaded files omitted)

    /** Files by id, each with its bridge when it is a bridge's. */
    async get(ids: string[], user: TAuthenticatedUser) {
        const {owner_select, creator_select, editor_select, applyUserJoins} = getUserJoins(File);

        const query = drizzledb
            .select({
                file: File,
                bridge: {
                    id: Bridge.id,
                    organization_id: Bridge.organization_id,
                    name: Bridge.name,
                    description: Bridge.description,
                    folder: Bridge.folder,
                    created_at: Bridge.created_at,
                    updated_at: Bridge.updated_at,
                },
                owner: owner_select,
                created_by: creator_select,
                updated_by: editor_select,
                // … (whether a linked record's customer sees the file, omitted)
            })
            .from(File)
            .leftJoin(Bridge, eq(Bridge.id, File.bridge_id))
            .where(inArray(File.id, ids))
            .$dynamic();

        applyUserJoins(query);

        const items = (await query).map(it => ({
            ...it.file,
            abac: it.file.owner_id === user.profileId ? it.file.abac : undefined,
            owner: it.owner,
            created_by: it.created_by,
            updated_by: it.updated_by,
            bridge: it.bridge,
        }));

        await this.populateItems(items, user);

        return {items};
    }

    async update(id: string, body: UpdateFileDto, user: TAuthenticatedUser) {
        if (body.path != null || body.name != null) await this.placeFile(id, body, user);

        let result: TFile;
        await drizzledb.transaction(async tx => {
            [result] = await tx.update(File)
                .set({
                    ...assignCommonUpdateColumns(File, body, user),

                    name: body.name,
                    description: body.description,
                    path: body.path,
                })
                .where(eq(File.id, id))
                .returning();

            await updateRecordLinks('file.file', result.id, body, user, tx);

            await addFileResources(result.id, body.add_resources, user, tx);
            await removeFileResources(result.id, body.remove_resources, tx);
        });

        OpenSearchService.upsert('file.file', OpenSearchTransform(result!, FileTransformer));

        return result!;
    }

    async delete(ids: string[], user: TAuthenticatedUser) {
        const files = await drizzledb
            .select({
                id: File.id,
                protected_url: File.protected_url,
                bucket_id: File.bucket_id,
                size: File.size,
                bridge_id: File.bridge_id,
                path: File.path,
                name: File.name,
            })
            .from(File)
            .where(inArray(File.id, ids));

        const gone = await this.deleteOnBridges(files.filter(it => it.bridge_id), user);
        const removed = files.filter(it => !it.bridge_id || gone.has(it.id));
        await this.forget(removed, user);

        return {
            deleted: removed.map(it => it.id),
            skipped: files.length - removed.length,
        };
    }

    async updateFolder(body: UpdateFolderDto, user: TAuthenticatedUser) {
        const name = body.name ?? body.path.slice(0, -1).split('/').pop()!;
        const parent = body.parent ?? body.path.slice(0, body.path.slice(0, -1).lastIndexOf('/') + 1);
        const destination = `${parent}${name}/`;
        if (destination === body.path) return {updated: [] as string[], skipped: 0, bridges: [] as string[]};
        if (destination.startsWith(body.path)) throw new Exception('a folder cannot move into itself', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.INTO_ITSELF);

        const bridges = await this.bridgeFolders(user);
        const holder = bridgeHolding(body.path, bridges);
        if (holder && holder.folder !== body.path) {
            if (isSyncedFolder(body.path, holder.folder)) throw new Exception('a synced folder is renamed, moved and removed in the bridge itself', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_SYNCED_FOLDER);
            if (bridgeHolding(destination, bridges)?.id !== holder.id || destination === holder.folder) throw new Exception('a bridge\'s files stay in its folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OUTSIDE);
            // Each synced folder may be on a disk of its own.
            if (syncedFolder(destination, holder.folder) !== syncedFolder(body.path, holder.folder) || isSyncedFolder(destination, holder.folder)) {
                throw new Exception('a bridge\'s files stay in their synced folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OTHER_FOLDER);
            }
            return {...await this.moveOnBridge(holder, body.path, destination, user), bridges: [] as string[]};
        }

        return this.moveInFiles(body.path, destination, bridges, user);
    }

    async deleteFolder(params: DeleteFolderDto, user: TAuthenticatedUser) {
        const bridges = await this.bridgeFolders(user);
        if (bridgesUnder(params.path, bridges).length) throw new Exception('a bridge\'s own folder stays in Files', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);
        const holder = bridgeHolding(params.path, bridges);
        if (holder && isSyncedFolder(params.path, holder.folder)) throw new Exception('a synced folder is renamed, moved and removed in the bridge itself', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_SYNCED_FOLDER);

        if (!params.delete_files) {
            const destination = params.destination!;
            if (destination.startsWith(params.path)) throw new Exception('a folder cannot move into itself', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.INTO_ITSELF);

            const into = bridgeHolding(destination, bridges);
            if (holder) {
                if (into?.id !== holder.id) throw new Exception('a bridge\'s files stay in its folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OUTSIDE);
                if (syncedFolder(destination, holder.folder) !== syncedFolder(params.path, holder.folder)) {
                    throw new Exception('a bridge\'s files stay in their synced folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OTHER_FOLDER);
                }
                const {updated, skipped} = await this.moveOnBridge(holder, params.path, destination, user, true);
                return {deleted: [] as string[], updated, skipped};
            }
            if (into) throw new Exception('files uploaded here stay out of a bridge\'s folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);

            const {updated, skipped} = await drizzledb.transaction(tx => this.moveFolderFiles(params.path, destination, user, tx));
            return {deleted: [] as string[], updated, skipped};
        }

        const readable = await this.folderFiles(params.path, user, 'READ', {id: File.id});
        const files = await this.folderFiles(params.path, user, 'DELETE', {id: File.id, protected_url: File.protected_url, bucket_id: File.bucket_id, size: File.size, bridge_id: File.bridge_id, path: File.path, name: File.name});

        const gone = holder
            ? await this.deleteOnBridges(files.filter(it => it.bridge_id === holder.id), user, computerFolder(params.path, holder.folder))
            : new Set<string>();
        const removed = files.filter(it => !it.bridge_id || gone.has(it.id));

        for (let i = 0; i < removed.length; i += FOLDER_BATCH) {
            await this.forget(removed.slice(i, i + FOLDER_BATCH), user);
        }

        return {
            deleted: removed.map(it => it.id),
            updated: [] as string[],
            skipped: readable.length - removed.length,
        };
    }

    /** Gives a bridge another folder in Files, its files with it; nothing changes on its computer. Answers the files' ids. */
    async moveBridgeFolder(bridge: TBridgeFolder, folder: string, user: TAuthenticatedUser, tx: TTransaction) {
        const [{folder: current}] = await tx.select({folder: Bridge.folder}).from(Bridge).where(eq(Bridge.id, bridge.id)).for('update');
        await tx.update(Bridge).set({folder, updated_by_id: user.profileId!}).where(eq(Bridge.id, bridge.id));

        const rows = await tx.update(File)
            .set({path: sql`${folder} || substring(${File.path} from char_length(${current}::text) + 1)`})
            .where(eq(File.bridge_id, bridge.id))
            .returning({id: File.id});
        return rows.map(it => it.id);
    }

    /** Whether uploaded files are in `folder` or under it. */
    async holdsUploads(folder: string, user: TAuthenticatedUser) {
        const [row] = await drizzledb
            .select({id: File.id})
            .from(File)
            .where(and(eq(File.organization_id, user.organizationId!), isNull(File.bridge_id), like(File.path, likePrefix(folder))))
            .limit(1);
        return !!row;
    }

    async bridgeFolders(user: TAuthenticatedUser): Promise<TBridgeFolder[]> {
        return drizzledb.select({id: Bridge.id, name: Bridge.name, folder: Bridge.folder}).from(Bridge).where(eq(Bridge.organization_id, user.organizationId!));
    }

    private async populateItems(items: any[], user: TAuthenticatedUser) {
        if (!items.length) return;

        await getTags(items, user);
        await getNotes(items, user);

        // Replace user profile IDs with user IDs
        replaceUserIds(items);

        // … (how many records each file is linked to, omitted)

        const bridgeIds = unique(items.filter(it => it.bridge_id).map(it => it.bridge_id as string));
        let keys: {id: string; folder: string; signing_key: string | null}[] = [];
        let pings: HeartbeatDto[] = [];
        if (bridgeIds.length) {
            [keys, pings] = await Promise.all([
                drizzledb.select({id: Bridge.id, folder: Bridge.folder, signing_key: Bridge.signing_key}).from(Bridge).where(inArray(Bridge.id, bridgeIds)),
                this.healthCM.mGet<HeartbeatDto>(bridgeIds.map(id => `bridges:heartbeat:${id}`)),
            ]);
        }

        await Promise.all(items.map(async file => {
            // … (an uploaded file's link is signed by the storage bucket that holds it; omitted)

            if (file.bridge_id) {
                const ping = pings.find(it => it.id === file.bridge_id);
                const bridge = keys.find(it => it.id === file.bridge_id);
                file.protected_url = ping && bridge ? this.signBridgeUrl(file, bridge, ping, user) : null;
                if (file.bridge && ping) file.bridge.heartbeat = ping;
            }
        }));
    }

    /** A link straight to the file on its bridge, over the local network, signed for an hour. */
    private signBridgeUrl(file: TFile, bridge: {folder: string; signing_key: string | null}, ping: HeartbeatDto, user: TAuthenticatedUser) {
        const base = (ping.tls_base_url || ping.base_url)?.replace(/\/+$/, '');
        if (!base || !/^https?:\/\//.test(base) || !bridge.signing_key) return null;

        const path = computerPath(file.path, file.name, bridge.folder);
        const expires = String(Math.floor(Date.now() / 1000) + 60 * 60);
        const sig = crypto.createHmac('sha256', bridge.signing_key).update(`${path}|${expires}|${user.id}`).digest('hex');

        return `${base}/files?${new URLSearchParams({path, expires, user_id: user.id, sig})}`;
    }

    private async placeFile(id: string, body: UpdateFileDto, user: TAuthenticatedUser) {
        const [file] = await drizzledb.select({bridge_id: File.bridge_id, path: File.path, name: File.name}).from(File).where(eq(File.id, id)).limit(1);
        const path = body.path ?? file.path;
        const name = body.name ?? file.name;
        const bridges = await this.bridgeFolders(user);
        const holder = bridgeHolding(path, bridges);

        if (!file.bridge_id) {
            if (holder && body.path != null && body.path !== file.path) throw new Exception('files uploaded here stay out of a bridge\'s folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);
            return;
        }

        if (path === file.path && name === file.name) return;
        const bridge = bridges.find(it => it.id === file.bridge_id)!;
        if (holder?.id !== bridge.id) throw new Exception('a bridge\'s files stay in its folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OUTSIDE);
        const from = syncedFolder(file.path, bridge.folder);
        if (!from || syncedFolder(path, bridge.folder) !== from) throw new Exception('a bridge\'s files stay in their synced folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OTHER_FOLDER);

        const [result] = await this.commands.send(bridge.id, {
            type: 'move',
            moves: [{from: computerPath(file.path, file.name, bridge.folder), to: computerPath(path, name, bridge.folder)}],
        });
        this.assertDone(result);
    }

    private assertDone(result?: TBridgeItemResult) {
        if (result?.ok) return;
        if (result?.error === 'exists') throw new Exception('the bridge\'s computer already has one by that name there', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_EXISTS);
        if (result?.error === 'not_found') throw new Exception('it is no longer on the bridge\'s computer', HttpStatus.NOT_FOUND, ErrorCodes.FILE.NOT_FOUND);
        throw new Exception(`the bridge could not make the change: ${result?.message ?? 'no answer'}`, HttpStatus.CONFLICT, ErrorCodes.BRIDGE.COMMAND_FAILED);
    }

    /** Deletes files from their bridges' computers, refusing before any is touched while one of the bridges is offline; answers the ids gone. */
    private async deleteOnBridges(files: {id: string; bridge_id: string | null; path: string; name: string}[], user: TAuthenticatedUser, prune?: string) {
        const gone = new Set<string>();
        if (!files.length) return gone;

        const bridges = await this.bridgeFolders(user);
        const groups = groupBy(files, 'bridge_id');
        for (const bridgeId of Object.keys(groups)) await this.commands.assertConnected(bridgeId);

        for (const [bridgeId, group] of Object.entries(groups)) {
            const bridge = bridges.find(it => it.id === bridgeId)!;
            const byPath = new Map(group.map(it => [computerPath(it.path, it.name, bridge.folder), it.id]));
            const results = await this.commands.send(bridgeId, {type: 'delete', paths: [...byPath.keys()], prune});
            for (const result of results) {
                if (result.ok || result.error === 'not_found') gone.add(byPath.get(result.path)!);
            }
        }

        return gone;
    }

    /** Takes deleted files out of Files: their rows, links, quota units and search entries. */
    async forget(files: {id: string}[], user: Pick<TAuthenticatedUser, 'target'>) {
        if (!files.length) return;
        const ids = files.map(it => it.id);

        await drizzledb.transaction(async tx => {
            // … (rows of uploaded files that share the same bytes are locked first; omitted)
            const gone = await tx.delete(File).where(inArray(File.id, ids)).returning({id: File.id, bridge_id: File.bridge_id});

            await deleteRelatedRows('file.file', gone.map(it => it.id), tx);

            // … (the bytes of uploaded files that no other row shares are taken off the `files_size` quota; omitted.
            // A bridge's files have no bytes here: they are on its computer.)

            await Billing.changeGlobalQuota({
                ...user.target,
                quota: 'files',
                by: -gone.length
            }, tx);
        });

        OpenSearchService.delete('file.file', 'id', ids);

        // … (the bytes of uploaded files are removed from their storage bucket; omitted)
    }

    /**
     * Moves a folder inside a bridge's folder on its computer: the whole directory when the member may change every
     * file the bridge synced there, else each file they may change. `merge` moves the files into a folder that exists.
     */
    private async moveOnBridge(bridge: TBridgeFolder, source: string, destination: string, user: TAuthenticatedUser, merge = false) {
        const readable = await this.folderFiles(source, user, 'READ', {id: File.id});
        const files = await this.folderFiles(source, user, 'UPDATE', {id: File.id, path: File.path, name: File.name}, bridge.id);
        if (!files.length) return {updated: [] as string[], skipped: readable.length};

        if (files.some(it => destination.length + it.path.length - source.length > MAX_PATH)) {
            throw new Exception('the new folder path is too long', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.PATH_TOO_LONG);
        }

        const [{count: all}] = await drizzledb.select({count: count()}).from(File).where(and(eq(File.bridge_id, bridge.id), like(File.path, likePrefix(source))));
        const moved = sql`${destination} || substring(${File.path} from char_length(${source}::text) + 1)`;

        let whole = !merge && files.length === all;
        if (whole) {
            const [result] = await this.commands.send(bridge.id, {
                type: 'move',
                moves: [{from: computerFolder(source, bridge.folder), to: computerFolder(destination, bridge.folder), dir: true}],
            });
            // A folder by that name is on the computer already: the files go into it, as folders merge in Files.
            if (result?.error === 'exists') whole = false;
            else this.assertDone(result);
        }

        let rows: TFile[];
        if (whole) {
            rows = await drizzledb.update(File)
                .set({updated_by_id: user.profileId!, path: moved})
                .where(and(eq(File.bridge_id, bridge.id), like(File.path, likePrefix(source))))
                .returning();
        } else {
            const byPath = new Map(files.map(it => [computerPath(it.path, it.name, bridge.folder), it]));
            const results = await this.commands.send(bridge.id, {
                type: 'move',
                moves: files.map(it => ({
                    from: computerPath(it.path, it.name, bridge.folder),
                    to: computerPath(`${destination}${it.path.slice(source.length)}`, it.name, bridge.folder),
                })),
                prune: computerFolder(source, bridge.folder),
            });
            const done = results.filter(it => it.ok).map(it => byPath.get(it.path)!.id);

            rows = [];
            for (let i = 0; i < done.length; i += FOLDER_BATCH) {
                rows.push(...await drizzledb.update(File)
                    .set({updated_by_id: user.profileId!, path: moved})
                    .where(inArray(File.id, done.slice(i, i + FOLDER_BATCH)))
                    .returning());
            }
        }

        if (rows.length) OpenSearchService.upsert('file.file', rows.flatMap(it => OpenSearchTransform(it, FileTransformer)));

        return {
            updated: rows.map(it => it.id),
            skipped: readable.length - rows.length,
        };
    }

    /**
     * Moves a folder that no bridge's folder holds: its uploaded files, and the folders of the bridges in it, which
     * changes nothing on their computers. A bridge the member may not change stays where it is.
     */
    private async moveInFiles(source: string, destination: string, bridges: TBridgeFolder[], user: TAuthenticatedUser) {
        const inside = bridgesUnder(source, bridges);
        const staying = bridges.filter(it => !inside.includes(it));
        if (bridgeHolding(destination, staying)) {
            if (inside.length) throw new Exception('another bridge\'s folder is there', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.FOLDER_TAKEN);
            throw new Exception('files uploaded here stay out of a bridge\'s folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);
        }

        const mayChange = inside.length && await this.authzService.hasPermissions(user, Permissions.BRIDGE_UPDATE.id, false);
        const moving: (TBridgeFolder & {to: string})[] = [];
        for (const bridge of inside) {
            if (!mayChange || !await this.authzService.hasBridgeAccess(user, bridge.id, 'UPDATE', false)) continue;
            const to = `${destination}${bridge.folder.slice(source.length)}`;
            if (to.length > MAX_PATH) throw new Exception('the new folder path is too long', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.PATH_TOO_LONG);
            if (reserved(to) || staying.some(it => overlaps(it.folder, to)) || await this.holdsUploads(to, user)) throw new Exception('the bridge\'s new folder is taken', HttpStatus.CONFLICT, ErrorCodes.BRIDGE.FOLDER_TAKEN);
            moving.push({...bridge, to});
        }

        return drizzledb.transaction(async tx => {
            const {updated, skipped} = await this.moveFolderFiles(source, destination, user, tx);
            const files: string[] = [];
            for (const bridge of moving) {
                files.push(...await this.moveBridgeFolder(bridge, bridge.to, user, tx));
            }

            return {
                updated: [...updated, ...files],
                skipped: Math.max(0, skipped - files.length),
                bridges: moving.map(it => it.id),
            };
        });
    }

    /** Moves the uploaded files of a folder and below it; a bridge's files move with their bridge. */
    private async moveFolderFiles(source: string, destination: string, user: TAuthenticatedUser, tx: TTransaction) {
        const readable = await this.folderFiles(source, user, 'READ', {id: File.id});
        const files = await this.folderFiles(source, user, 'UPDATE', {id: File.id, path: File.path}, null);

        if (files.some(it => destination.length + it.path.length - source.length > MAX_PATH)) {
            throw new Exception('the new folder path is too long', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.PATH_TOO_LONG);
        }

        const rows: TFile[] = [];
        for (let i = 0; i < files.length; i += FOLDER_BATCH) {
            rows.push(...await tx.update(File)
                .set({
                    updated_by_id: user.profileId!,
                    path: sql`${destination} || substring(${File.path} from char_length(${source}::text) + 1)`,
                })
                .where(inArray(File.id, files.slice(i, i + FOLDER_BATCH).map(it => it.id)))
                .returning());
        }

        if (rows.length) OpenSearchService.upsert('file.file', rows.flatMap(it => OpenSearchTransform(it, FileTransformer)));

        return {
            updated: rows.map(it => it.id),
            skipped: readable.length - rows.length,
        };
    }

    /** The files in a folder and below it that `action` allows: a bridge's (`bridgeId`), uploaded ones (`null`), or all. */
    private folderFiles<T extends Record<string, any>>(folder: string, user: TAuthenticatedUser, action: 'READ' | 'UPDATE' | 'DELETE', fields: T, bridgeId?: string | null) {
        const query = drizzledb
            .select(fields)
            .from(File)
            .where(and(
                eq(File.organization_id, user.organizationId!),
                like(File.path, likePrefix(folder)),
                bridgeId === null ? isNull(File.bridge_id) : bridgeId ? eq(File.bridge_id, bridgeId) : undefined,
            ))
            .$dynamic();

        ABACService.inject(user, File, query, action);

        return query;
    }
}

const likePrefix = (folder: string) => `${folder.replace(/[\\%_]/g, '\\$&')}%`;

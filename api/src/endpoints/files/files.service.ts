import {HttpStatus, Injectable} from '@nestjs/common';
import {and, asc, count, desc, eq, ilike, inArray, like, ne, sql, SQL} from 'drizzle-orm';
import {drizzledb} from '../../database';
import {Bridge, File, TFile} from '../../database/schemas';
import {ADMIN_USER_ID} from '../../shared/constants';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum';
import {Exception} from '../../shared/exceptions/exception';
import {BridgesService, ONLINE_WITHIN} from '../bridges/bridges.service';
import {THeartbeat} from '../bridges/dto/heartbeat.dto';
import {BridgeCommands, TBridgeItemResult} from '../bridges/sockets/bridge-commands.service';
import {UsersSocket} from '../users/sockets/users.socket';
import {DeleteFolderDto} from './dto/delete-folder.dto';
import {SearchFilesDto} from './dto/search-files.dto';
import {UpdateFileDto} from './dto/update-file.dto';
import {UpdateFolderDto} from './dto/update-folder.dto';
import {bridgeHolding, bridgesUnder, computerFolder, computerPath, isSyncedFolder, normalizeFolder, syncedFolder, TBridgeFolder} from './utils/bridge-paths';
import {bridgeBase, signBridgeUrl} from './utils/sign';

const FOLDER_BATCH = 1000;
const MAX_PATH = 1020;

type TBridgeKeys = TBridgeFolder & {signing_key: string | null};

/**
 * Files: the ones bridges mirror. A bridge's file lives on its computer: its link is signed for the bridge's local
 * address (`signBridgeUrl`), and moving, renaming or deleting it is a command the bridge runs before the row changes
 * (`placeFile`, `moveOnBridge`, `deleteOnBridges`).
 */
@Injectable()
export class FilesService {
    constructor(
        private readonly bridges: BridgesService,
        private readonly commands: BridgeCommands,
        private readonly userSocket: UsersSocket,
    ) {
    }

    /** Lists files: a folder's (`path`), a bridge's, or those whose name matches `search`; a folder's subfolders with them. */
    async paginate(params: SearchFilesDto) {
        const folder = params.path != null ? normalizeFolder(params.path) : null;
        const conditions: (SQL | undefined)[] = [
            params.bridge_id ? eq(File.bridge_id, params.bridge_id) : undefined,
            params.search ? ilike(File.name, `%${escapeLike(params.search)}%`) : undefined,
            // A search looks under the folder; browsing shows what is right in it.
            folder && params.search ? like(File.path, likePrefix(folder)) : undefined,
            folder && !params.search ? eq(File.path, folder) : undefined,
        ];
        const where = and(...conditions);
        const direction = params.order === 'desc' ? desc : asc;

        const [rows, [{total}]] = await Promise.all([
            drizzledb.select().from(File).where(where)
                .orderBy(direction(File[params.sort_by]), asc(File.id))
                .limit(params.limit).offset(params.offset),
            drizzledb.select({total: count()}).from(File).where(where),
        ]);

        const bridges = await this.bridgeKeys();
        const pings = await this.bridges.heartbeats(bridges.map(it => it.id));
        const result: Record<string, unknown> = {
            items: rows.map(row => this.present(row, bridges, pings)),
            total: Number(total),
            limit: params.limit,
            offset: params.offset,
        };

        if (folder && !params.search) {
            const holder = bridgeHolding(folder, bridges);
            result.bridge = holder ? {id: holder.id, name: holder.name, folder: holder.folder} : null;
            result.subfolders = await this.subfolders(folder, bridges, pings, params.bridge_id);
        }

        return result;
    }

    /** A file, with its bridge and a link to it on the bridge, signed for an hour. */
    async get(id: string) {
        const [row] = await drizzledb.select().from(File).where(eq(File.id, id));
        if (!row) throw new Exception('file not found', HttpStatus.NOT_FOUND, ErrorCodes.FILE.NOT_FOUND);
        const bridges = await this.bridgeKeys();
        return this.present(row, bridges, await this.bridges.heartbeats([row.bridge_id]));
    }

    /** Renames or moves a file: the bridge does it on its computer first, then the row follows. */
    async update(id: string, body: UpdateFileDto) {
        const [file] = await drizzledb.select().from(File).where(eq(File.id, id));
        if (!file) throw new Exception('file not found', HttpStatus.NOT_FOUND, ErrorCodes.FILE.NOT_FOUND);

        const path = body.path != null ? normalizeFolder(body.path) : file.path;
        const name = body.name ?? file.name;
        if (path !== file.path || name !== file.name) {
            await this.placeFile(file, path, name);
            await drizzledb.update(File).set({name, path}).where(eq(File.id, id));
            this.userSocket.notifyReload({table: 'file.file', event: 'updated', ids: [id]});
        }

        return this.get(id);
    }

    /** Deletes a file on its bridge's computer; its row goes once the bridge says it is gone. */
    async delete(id: string) {
        const files = await drizzledb.select({id: File.id, bridge_id: File.bridge_id, path: File.path, name: File.name}).from(File).where(eq(File.id, id));
        if (!files.length) throw new Exception('file not found', HttpStatus.NOT_FOUND, ErrorCodes.FILE.NOT_FOUND);

        const {gone, errors} = await this.deleteOnBridges(files);
        await this.forget([...gone]);

        return {
            deleted: [...gone],
            skipped: files.length - gone.size,
            errors,
        };
    }

    /** Renames or moves a folder inside a synced folder, on the bridge's computer first. */
    async updateFolder(body: UpdateFolderDto) {
        const source = normalizeFolder(body.path);
        const name = body.name ?? source.slice(0, -1).split('/').pop()!;
        const parent = body.parent != null ? normalizeFolder(body.parent) : source.slice(0, source.slice(0, -1).lastIndexOf('/') + 1);
        const destination = `${parent}${name}/`;
        if (destination === source) return {updated: [] as string[], skipped: 0};
        if (destination.startsWith(source)) throw new Exception('a folder cannot move into itself', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.INTO_ITSELF);

        const bridges = await this.bridgeKeys();
        const holder = bridgeHolding(source, bridges);
        if (!holder) throw new Exception('no bridge holds that folder', HttpStatus.NOT_FOUND, ErrorCodes.FILE.NOT_FOUND);
        if (holder.folder === source) throw new Exception('a bridge\'s own folder follows its name: rename the bridge instead', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);
        if (isSyncedFolder(source, holder.folder)) throw new Exception('a synced folder is renamed, moved and removed in the bridge itself', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_SYNCED_FOLDER);
        if (bridgeHolding(destination, bridges)?.id !== holder.id || destination === holder.folder) throw new Exception('a bridge\'s files stay in its folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OUTSIDE);
        // Each synced folder may be on a disk of its own.
        if (syncedFolder(destination, holder.folder) !== syncedFolder(source, holder.folder) || isSyncedFolder(destination, holder.folder)) {
            throw new Exception('a bridge\'s files stay in their synced folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OTHER_FOLDER);
        }

        return this.moveOnBridge(holder, source, destination);
    }

    /** Deletes a folder inside a synced folder with its files, or moves its files elsewhere in the same synced folder first. */
    async deleteFolder(params: DeleteFolderDto) {
        const source = normalizeFolder(params.path);
        if (source === '/') throw new Exception('a bridge\'s own folder stays in Files', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);

        const bridges = await this.bridgeKeys();
        if (bridgesUnder(source, bridges).length) throw new Exception('a bridge\'s own folder stays in Files', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_FOLDER);
        const holder = bridgeHolding(source, bridges);
        if (!holder) throw new Exception('no bridge holds that folder', HttpStatus.NOT_FOUND, ErrorCodes.FILE.NOT_FOUND);
        if (isSyncedFolder(source, holder.folder)) throw new Exception('a synced folder is renamed, moved and removed in the bridge itself', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_SYNCED_FOLDER);

        if (params.delete_files === 'false') {
            const destination = normalizeFolder(params.destination!);
            if (destination.startsWith(source)) throw new Exception('a folder cannot move into itself', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.INTO_ITSELF);
            if (bridgeHolding(destination, bridges)?.id !== holder.id || destination === holder.folder) throw new Exception('a bridge\'s files stay in its folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OUTSIDE);
            if (syncedFolder(destination, holder.folder) !== syncedFolder(source, holder.folder)) {
                throw new Exception('a bridge\'s files stay in their synced folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OTHER_FOLDER);
            }
            const {updated, skipped} = await this.moveOnBridge(holder, source, destination, true);
            return {deleted: [] as string[], updated, skipped};
        }

        const files = await drizzledb.select({id: File.id, bridge_id: File.bridge_id, path: File.path, name: File.name})
            .from(File)
            .where(and(eq(File.bridge_id, holder.id), like(File.path, likePrefix(source))));

        const {gone, errors} = await this.deleteOnBridges(files, computerFolder(source, holder.folder));
        await this.forget([...gone]);

        return {
            deleted: [...gone],
            updated: [] as string[],
            skipped: files.length - gone.size,
            errors,
        };
    }

    /** The file as the API shows it: its row, its bridge, and links to it on the bridge when the bridge can be reached. */
    private present(row: TFile, bridges: TBridgeKeys[], pings: Map<string, THeartbeat>) {
        const bridge = bridges.find(it => it.id === row.bridge_id);
        const ping = pings.get(row.bridge_id);
        const base = bridgeBase(ping);
        const path = bridge ? computerPath(row.path, row.name, bridge.folder) : null;
        const sign = (download: boolean) => base && path && bridge?.signing_key
            ? signBridgeUrl({base, path, userId: ADMIN_USER_ID, signingKey: bridge.signing_key, download})
            : null;

        return {
            ...row,
            bridge: bridge ? {
                id: bridge.id,
                name: bridge.name,
                folder: bridge.folder,
                online: !!ping && Date.parse(ping.last_seen_at) >= Date.now() - ONLINE_WITHIN,
            } : null,
            bridge_path: path,
            url: sign(false),
            download_url: sign(true),
        };
    }

    /**
     * The folders right inside `folder`, with how many files are under each. A bridge's folder shows even before it
     * holds a file, and so does each folder its heartbeat says it syncs.
     */
    private async subfolders(folder: string, bridges: TBridgeKeys[], pings: Map<string, THeartbeat>, bridgeId?: string) {
        const rows = await drizzledb
            .select({
                name: sql<string>`split_part(substring(${File.path} from char_length(${folder}::text) + 1), '/', 1)`,
                count: count(),
            })
            .from(File)
            .where(and(like(File.path, likePrefix(folder)), ne(File.path, folder), bridgeId ? eq(File.bridge_id, bridgeId) : undefined))
            .groupBy(sql`1`)
            .orderBy(sql`1`);

        const found = new Map(rows.map(it => [it.name, Number(it.count)]));
        for (const bridge of bridges) {
            if (bridgeId && bridge.id !== bridgeId) continue;
            if (bridge.folder !== folder && bridge.folder.startsWith(folder)) {
                const name = bridge.folder.slice(folder.length).split('/')[0];
                if (!found.has(name)) found.set(name, 0);
            } else if (bridge.folder === folder) {
                for (const synced of pings.get(bridge.id)?.folders ?? []) {
                    if (!found.has(synced.name)) found.set(synced.name, 0);
                }
            }
        }

        return [...found]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, files]) => {
                const path = `${folder}${name}/`;
                const holder = bridgeHolding(path, bridges);
                return {name, path, files, bridge: holder ? {id: holder.id, name: holder.name, folder: holder.folder} : null};
            });
    }

    private bridgeKeys(): Promise<TBridgeKeys[]> {
        return drizzledb.select({id: Bridge.id, name: Bridge.name, folder: Bridge.folder, signing_key: Bridge.signing_key}).from(Bridge);
    }

    /** Checks a rename or move of a file stays in its synced folder, then has its bridge make it. */
    private async placeFile(file: TFile, path: string, name: string) {
        const bridges = await this.bridgeKeys();
        const bridge = bridges.find(it => it.id === file.bridge_id)!;
        const holder = bridgeHolding(path, bridges);
        if (holder?.id !== bridge.id) throw new Exception('a bridge\'s files stay in its folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OUTSIDE);
        const from = syncedFolder(file.path, bridge.folder);
        if (!from || syncedFolder(path, bridge.folder) !== from) throw new Exception('a bridge\'s files stay in their synced folder', HttpStatus.CONFLICT, ErrorCodes.FILE.BRIDGE_OTHER_FOLDER);
        if (path.length + name.length > MAX_PATH) throw new Exception('the new path is too long', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.PATH_TOO_LONG);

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
        throw new Exception(`the bridge could not make the change: ${result?.message ?? result?.error ?? 'no answer'}`, HttpStatus.CONFLICT, ErrorCodes.BRIDGE.COMMAND_FAILED);
    }

    /**
     * Deletes files from their bridges' computers, refusing before any is touched while one of the bridges is offline.
     * Answers the ids gone (deleted, or already not there) and why the others stayed.
     */
    private async deleteOnBridges(files: {id: string; bridge_id: string; path: string; name: string}[], prune?: string) {
        const gone = new Set<string>();
        const errors: {id: string; error?: string; message?: string}[] = [];
        if (!files.length) return {gone, errors};

        const bridges = await this.bridgeKeys();
        const groups = Map.groupBy(files, it => it.bridge_id);
        for (const bridgeId of groups.keys()) await this.commands.assertConnected(bridgeId);

        for (const [bridgeId, group] of groups) {
            const bridge = bridges.find(it => it.id === bridgeId)!;
            const byPath = new Map(group.map(it => [computerPath(it.path, it.name, bridge.folder), it.id]));
            const results = await this.commands.send(bridgeId, {type: 'delete', paths: [...byPath.keys()], prune});
            for (const result of results) {
                const id = byPath.get(result.path);
                if (!id) continue;
                if (result.ok || result.error === 'not_found') gone.add(id);
                else errors.push({id, error: result.error, message: result.message});
            }
        }

        return {gone, errors};
    }

    /** Takes deleted files out of Files. */
    private async forget(ids: string[]) {
        for (let i = 0; i < ids.length; i += FOLDER_BATCH) {
            await drizzledb.delete(File).where(inArray(File.id, ids.slice(i, i + FOLDER_BATCH)));
        }
        if (ids.length) this.userSocket.notifyReload({table: 'file.file', event: 'deleted', ids});
    }

    /**
     * Moves a folder inside a bridge's folder on its computer: the whole directory at once, or with `merge` (or when a
     * folder by that name is there already) each file into it.
     */
    private async moveOnBridge(bridge: TBridgeFolder, source: string, destination: string, merge = false) {
        const files = await drizzledb.select({id: File.id, path: File.path, name: File.name})
            .from(File)
            .where(and(eq(File.bridge_id, bridge.id), like(File.path, likePrefix(source))));
        if (!files.length) return {updated: [] as string[], skipped: 0};

        if (files.some(it => destination.length + it.path.length - source.length > MAX_PATH)) {
            throw new Exception('the new folder path is too long', HttpStatus.BAD_REQUEST, ErrorCodes.FILE.FOLDER.PATH_TOO_LONG);
        }

        const moved = sql`${destination} || substring(${File.path} from char_length(${source}::text) + 1)`;

        let whole = !merge;
        if (whole) {
            const [result] = await this.commands.send(bridge.id, {
                type: 'move',
                moves: [{from: computerFolder(source, bridge.folder), to: computerFolder(destination, bridge.folder), dir: true}],
            });
            // A folder by that name is on the computer already: the files go into it, as folders merge in Files.
            if (result?.error === 'exists') whole = false;
            else this.assertDone(result);
        }

        let updated: string[];
        if (whole) {
            updated = (await drizzledb.update(File)
                .set({path: moved})
                .where(and(eq(File.bridge_id, bridge.id), like(File.path, likePrefix(source))))
                .returning({id: File.id})).map(it => it.id);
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
            const done = results.filter(it => it.ok).map(it => byPath.get(it.path)?.id).filter((it): it is string => !!it);

            updated = [];
            for (let i = 0; i < done.length; i += FOLDER_BATCH) {
                updated.push(...(await drizzledb.update(File)
                    .set({path: moved})
                    .where(inArray(File.id, done.slice(i, i + FOLDER_BATCH)))
                    .returning({id: File.id})).map(it => it.id));
            }
        }

        if (updated.length) this.userSocket.notifyReload({table: 'file.file', event: 'updated', ids: updated});

        return {
            updated,
            skipped: files.length - updated.length,
        };
    }
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');
const likePrefix = (folder: string) => `${escapeLike(folder)}%`;

import {computerPath, filesPlace} from '../../files/utils/bridge-paths';

/** One file as the bridge reports it in `POST /bridges/sync`. */
export type TSyncItem = {
    path: string;
    name: string;
    size: number;
    content_type?: string;
    inode: string;
    modified_at?: string;
};

/** One entry of the sync's answer: the row id of the file at `path` on the bridge, which it keeps in `index.txt`. */
export type TSyncAttribution = {path: string; deviceFileIno: string; fileId: string};

export const UPSERT_CHUNK = 1000;

export function chunks<T>(items: T[], size: number): T[][] {
    const result: T[][] = [];
    for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
    return result;
}

/** The `file.file` row a reported file becomes: in its bridge's folder in Files, stamped with this sync's time. */
export function syncRow(item: TSyncItem, bridgeId: string, bridgeFolder: string, stamp: Date) {
    const place = filesPlace(item.path, bridgeFolder);
    const modified = item.modified_at ? new Date(item.modified_at) : null;
    return {
        bridge_id: bridgeId,
        inode: item.inode,
        name: place.name,
        path: place.path,
        size: item.size,
        content_type: item.content_type || 'application/octet-stream',
        modified_at: modified && !Number.isNaN(modified.getTime()) ? modified : null,
        updated_at: stamp,
    };
}

/** The answer's entries for the rows the upsert returned, keyed by the bridge's own paths. */
export function attribution(rows: {id: string; inode: string; path: string; name: string}[], bridgeFolder: string): TSyncAttribution[] {
    return rows.map(row => ({path: computerPath(row.path, row.name, bridgeFolder), deviceFileIno: row.inode, fileId: row.id}));
}

/** The sync's progress for `bridge_sync`: up to 95 while rows are written, 100 once it is done. */
export const syncPercent = (done: number, total: number) => total ? Math.min(95, Math.round((done / total) * 95)) : 95;

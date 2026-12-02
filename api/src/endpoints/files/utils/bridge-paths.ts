/**
 * Paths in Files and on a bridge's computer. In Files each bridge has a folder of its own at the top
 * (`/Reception PC/`), and each folder it syncs is a subfolder of it (`/Reception PC/Scans/`). The bridge knows its
 * files by their path under its synced folders' names (`/Scans/2026/a.pdf`). Folders in Files have a slash at each end.
 */

/** A bridge's folder in Files, with a slash at each end (`/Reception PC/`). */
export type TBridgeFolder = {id: string; name: string; folder: string};

export const overlaps = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** A folder path as Files keeps it: one slash at each end, none doubled (`Scans//2026` → `/Scans/2026/`; `` → `/`). */
export function normalizeFolder(path: string) {
    const inner = path.replace(/\\/g, '/').split('/').filter(Boolean).join('/');
    return inner ? `/${inner}/` : '/';
}

/** The bridge whose folder is `folder` or holds it. */
export const bridgeHolding = <T extends TBridgeFolder>(folder: string, bridges: T[]) => bridges.find(it => folder.startsWith(it.folder));

/**
 * The synced folder a path in a bridge's folder is in: one of the folders the bridge syncs on its computer, the first
 * level inside its folder (`/Reception PC/Scans/`); null at the folder's top, which holds them alone.
 */
export const syncedFolder = (path: string, bridgeFolder: string) => {
    if (!path.startsWith(bridgeFolder)) return null;
    const name = path.slice(bridgeFolder.length).split('/')[0];
    return name ? `${bridgeFolder}${name}/` : null;
};

/** Whether `folder` is one of a bridge's synced folders, which the bridge itself adds, renames and removes. */
export const isSyncedFolder = (folder: string, bridgeFolder: string) => syncedFolder(folder, bridgeFolder) === folder;

/** The bridges whose folders are `folder` or under it. */
export const bridgesUnder = <T extends TBridgeFolder>(folder: string, bridges: T[]) => bridges.filter(it => it.folder.startsWith(folder));

/** Where a folder in Files is on its bridge's computer, without a trailing slash (`/Scans`, `/` for the bridge's own folder). */
export const computerFolder = (folder: string, bridgeFolder: string) => `/${folder.slice(bridgeFolder.length).replace(/\/$/, '')}`;

/** Where a file in Files is on its bridge's computer (`/Scans/a.pdf`). */
export const computerPath = (folder: string, name: string, bridgeFolder: string) => `/${folder.slice(bridgeFolder.length)}${name}`;

/** Where a file on the computer (`/Scans/a.pdf`) sits in Files. */
export function filesPlace(path: string, bridgeFolder: string) {
    const slash = path.lastIndexOf('/');
    return {
        path: `${bridgeFolder}${path.slice(1, slash + 1)}`,
        name: path.slice(slash + 1),
    };
}

/** The folder a bridge takes, its name in Files' terms: `/Reception PC/`, then `/Reception PC 2/`… past the folders in use. */
export function freeFolder(name: string, taken: (folder: string) => boolean) {
    const base = name.replace(/[/\\]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 240) || 'Bridge';
    for (let n = 1; ; n++) {
        const folder = `/${n === 1 ? base : `${base} ${n}`}/`;
        if (!taken(folder)) return folder;
    }
}

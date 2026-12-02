import {describe, expect, it} from 'vitest';
import {
    bridgeHolding, bridgesUnder, computerFolder, computerPath, filesPlace, freeFolder, isSyncedFolder, normalizeFolder, overlaps, syncedFolder,
} from '../../src/endpoints/files/utils/bridge-paths';

const reception = {id: 'b1', name: 'Reception PC', folder: '/Reception PC/'};
const lab = {id: 'b2', name: 'Lab', folder: '/Lab/'};
const bridges = [reception, lab];

describe('paths between Files and a bridge', () => {
    it('puts a file of the bridge in its folder in Files', () => {
        expect(filesPlace('/Scans/2026/a.pdf', '/Reception PC/')).toEqual({path: '/Reception PC/Scans/2026/', name: 'a.pdf'});
        expect(filesPlace('/Scans/a.pdf', '/Reception PC/')).toEqual({path: '/Reception PC/Scans/', name: 'a.pdf'});
    });

    it('finds the file on the bridge from Files', () => {
        expect(computerPath('/Reception PC/Scans/2026/', 'a.pdf', '/Reception PC/')).toBe('/Scans/2026/a.pdf');
        expect(computerFolder('/Reception PC/Scans/2026/', '/Reception PC/')).toBe('/Scans/2026');
        expect(computerFolder('/Reception PC/', '/Reception PC/')).toBe('/');
    });

    it('round-trips', () => {
        for (const path of ['/Scans/a.pdf', '/Scans/2026/x y/ά.pdf', '/Scans 2/a,b.txt']) {
            const place = filesPlace(path, '/Reception PC/');
            expect(computerPath(place.path, place.name, '/Reception PC/')).toBe(path);
        }
    });
});

describe('synced folders', () => {
    it('is the first level inside the bridge\'s folder', () => {
        expect(syncedFolder('/Reception PC/Scans/2026/', '/Reception PC/')).toBe('/Reception PC/Scans/');
        expect(syncedFolder('/Reception PC/', '/Reception PC/')).toBeNull();
        expect(syncedFolder('/Lab/Scans/', '/Reception PC/')).toBeNull();
        expect(isSyncedFolder('/Reception PC/Scans/', '/Reception PC/')).toBe(true);
        expect(isSyncedFolder('/Reception PC/Scans/2026/', '/Reception PC/')).toBe(false);
    });
});

describe('bridges in Files', () => {
    it('finds the bridge holding a folder', () => {
        expect(bridgeHolding('/Reception PC/Scans/', bridges)).toBe(reception);
        expect(bridgeHolding('/Lab/', bridges)).toBe(lab);
        expect(bridgeHolding('/Other/', bridges)).toBeUndefined();
        expect(bridgesUnder('/', bridges)).toEqual(bridges);
        expect(bridgesUnder('/Lab/', bridges)).toEqual([lab]);
    });

    it('gives a new bridge a free folder', () => {
        const taken = (folder: string) => bridges.some(it => overlaps(it.folder, folder));
        expect(freeFolder('Front desk', taken)).toBe('/Front desk/');
        expect(freeFolder('Reception PC', taken)).toBe('/Reception PC 2/');
        expect(freeFolder('a/b\\c', taken)).toBe('/a-b-c/');
        expect(freeFolder('   ', taken)).toBe('/Bridge/');
    });

    it('normalizes folder paths', () => {
        expect(normalizeFolder('Reception PC//Scans')).toBe('/Reception PC/Scans/');
        expect(normalizeFolder('/Reception PC/Scans/')).toBe('/Reception PC/Scans/');
        expect(normalizeFolder('')).toBe('/');
        expect(normalizeFolder('/')).toBe('/');
    });
});

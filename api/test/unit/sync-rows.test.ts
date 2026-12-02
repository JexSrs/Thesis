import {describe, expect, it} from 'vitest';
import {attribution, chunks, syncPercent, syncRow, UPSERT_CHUNK} from '../../src/endpoints/bridges/utils/sync-rows';

const stamp = new Date('2026-11-30T10:00:00Z');

describe('sync rows', () => {
    it('turns a reported file into its row in the bridge\'s folder', () => {
        expect(syncRow({path: '/Scans/2026/a.pdf', name: 'a.pdf', size: 12, content_type: 'application/pdf', inode: '1a2b3c4d:42', modified_at: '2026-11-29T08:00:00Z'}, 'b1', '/Reception PC/', stamp))
            .toEqual({
                bridge_id: 'b1',
                inode: '1a2b3c4d:42',
                name: 'a.pdf',
                path: '/Reception PC/Scans/2026/',
                size: 12,
                content_type: 'application/pdf',
                modified_at: new Date('2026-11-29T08:00:00Z'),
                updated_at: stamp,
            });
    });

    it('fills in a missing type and time', () => {
        const row = syncRow({path: '/Scans/x', name: 'x', size: 0, inode: '1:2'}, 'b1', '/R/', stamp);
        expect(row.content_type).toBe('application/octet-stream');
        expect(row.modified_at).toBeNull();
    });

    it('answers each row by the bridge\'s own path, as the agent keys index.txt', () => {
        expect(attribution([{id: 'f1', inode: '1a2b3c4d:42', path: '/Reception PC/Scans/2026/', name: 'a.pdf'}], '/Reception PC/'))
            .toEqual([{path: '/Scans/2026/a.pdf', deviceFileIno: '1a2b3c4d:42', fileId: 'f1'}]);
    });

    it('a renamed file is the same identity at a new path: the same row, a new path', () => {
        const before = syncRow({path: '/Scans/a.pdf', name: 'a.pdf', size: 5, inode: 'f:1'}, 'b1', '/R/', stamp);
        const after = syncRow({path: '/Scans/2026/b.pdf', name: 'b.pdf', size: 5, inode: 'f:1'}, 'b1', '/R/', stamp);
        expect([after.bridge_id, after.inode]).toEqual([before.bridge_id, before.inode]);
        expect([after.path, after.name]).toEqual(['/R/Scans/2026/', 'b.pdf']);
    });

    it('upserts in chunks of 1000', () => {
        expect(UPSERT_CHUNK).toBe(1000);
        const parts = chunks(Array.from({length: 2500}, (_, i) => i), UPSERT_CHUNK);
        expect(parts.map(it => it.length)).toEqual([1000, 1000, 500]);
        expect(chunks([], UPSERT_CHUNK)).toEqual([]);
    });

    it('reports progress up to 95 while writing', () => {
        expect(syncPercent(0, 10)).toBe(0);
        expect(syncPercent(5, 10)).toBe(48);
        expect(syncPercent(10, 10)).toBe(95);
        expect(syncPercent(0, 0)).toBe(95);
    });
});

import {createHmac} from 'node:crypto';
import {io, Socket} from 'socket.io-client';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

/**
 * The whole bridge flow against a running API (`test/e2e.sh` starts one with docker compose). This test plays the
 * part of the bridge with the same wire format as the Go agent: claim, heartbeat, sync, the `/bridges` socket and
 * its command acknowledgements. It plays the portal with the admin token.
 */
const API = (process.env.API_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const TOKEN = process.env.ADMIN_TOKEN ?? '';
const BASE_URL = 'http://192.168.1.50:6789';

type Json = any;

async function call(method: string, path: string, init: {body?: unknown; headers?: Record<string, string>; admin?: boolean} = {}) {
    const response = await fetch(`${API}${path}`, {
        method,
        headers: {
            ...(init.body !== undefined ? {'Content-Type': 'application/json'} : {}),
            ...(init.admin === false ? {} : {Authorization: `Bearer ${TOKEN}`}),
            ...init.headers,
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const text = await response.text();
    let body: Json = text;
    try {
        body = JSON.parse(text);
    } catch {
        // not JSON
    }
    return {status: response.status, body};
}

describe('bridge flow', () => {
    let claim: Json;
    let bridgeAuth: Record<string, string>;
    let socket: Socket | undefined;
    const received: Json[] = [];
    /** How the fake bridge answers each command: by default every item is done. */
    let answer = (command: Json) => ({
        items: (command.type === 'move' ? command.moves.map((m: Json) => m.from) : command.paths).map((path: string) => ({path, ok: true})),
    });

    beforeAll(() => {
        if (!TOKEN) throw new Error('set ADMIN_TOKEN (and API_URL) to run the end-to-end tests');
    });

    afterAll(() => {
        socket?.disconnect();
    });

    it('is healthy', async () => {
        const {status, body} = await call('GET', '/healthz', {admin: false});
        expect(status).toBe(200);
        expect(body).toEqual({status: 'ok'});
    });

    it('refuses user routes without the admin token', async () => {
        expect((await call('GET', '/bridges', {admin: false})).status).toBe(401);
        expect((await call('GET', '/bridges', {headers: {Authorization: 'Bearer wrong-token-wrong-token'}})).status).toBe(401);
    });

    it('pairs: code, claim once, credentials', async () => {
        const created = await call('POST', '/bridges');
        expect(created.status).toBe(201);
        expect(created.body.code).toMatch(/^[A-Z0-9]{8}$/);
        const expiresIn = Date.parse(created.body.expires_at) - Date.now();
        expect(expiresIn).toBeGreaterThan(14 * 60 * 1000);
        expect(expiresIn).toBeLessThanOrEqual(15 * 60 * 1000);

        const claimed = await call('POST', '/bridges/claim', {admin: false, body: {code: created.body.code, base_url: BASE_URL, name: `e2e-${Date.now()}`}});
        expect(claimed.status).toBe(201);
        claim = claimed.body;
        expect(claim.client_id).toHaveLength(32);
        expect(claim.client_secret).toHaveLength(32);
        expect(claim.signing_key).toMatch(/^[0-9a-f]{64}$/);
        expect(claim.subdomain).toBe(claim.id.replace(/-/g, ''));
        expect(typeof claim.organizationId).toBe('string');
        expect(Array.isArray(claim.allowed_origin)).toBe(true);
        expect(claim.tls_cert_pem).toBeNull();

        // The code works once.
        const again = await call('POST', '/bridges/claim', {admin: false, body: {code: created.body.code}});
        expect(again.status).toBe(404);
        expect(again.body.code).toBe('bridge.pairing-code-invalid');

        bridgeAuth = {'X-Client-Id': claim.client_id, 'X-Client-Secret': claim.client_secret};
    });

    it('refuses wrong bridge credentials', async () => {
        const {status, body} = await call('POST', '/bridges/heartbeat', {admin: false, headers: {...bridgeAuth, 'X-Client-Secret': 'x'.repeat(32)}, body: {version: '1.0.0'}});
        expect(status).toBe(404);
        expect(body.code).toBe('bridge.not-found');
    });

    it('takes a heartbeat: online, and the signing key when the bridge has none', async () => {
        const beat = await call('POST', '/bridges/heartbeat', {
            admin: false,
            headers: bridgeAuth,
            body: {version: '1.2.3', base_url: BASE_URL, has_signing_key: false, files: 0, folders: [{name: 'Scans', path: '/data/Scans', free_bytes: 1000}], os: 'linux', arch: 'amd64'},
        });
        expect(beat.status).toBe(200);
        expect(beat.body.success).toBe(true);
        expect(beat.body.signing_key).toBe(claim.signing_key);
        expect(Array.isArray(beat.body.allowed_origin)).toBe(true);
        expect(beat.body.tls_cert_pem).toBeUndefined();

        const withKey = await call('POST', '/bridges/heartbeat', {admin: false, headers: bridgeAuth, body: {version: '1.2.3', base_url: BASE_URL, has_signing_key: true}});
        expect(withKey.body.signing_key).toBeUndefined();

        const {body: bridge} = await call('GET', `/bridges/${claim.id}`);
        expect(bridge.online).toBe(true);
        expect(bridge.version).toBe('1.2.3');
        expect(bridge.heartbeat.base_url).toBe(BASE_URL);
        expect(bridge.client_secret).toBeUndefined();
        expect(bridge.signing_key).toBeUndefined();
    });

    let fileA: string;

    it('syncs: full, then a rename keeps the id, then a delete', async () => {
        const full = await call('POST', '/bridges/sync', {
            admin: false,
            headers: bridgeAuth,
            body: {
                mode: 'full',
                files: [
                    {path: '/Scans/2026/a.pdf', name: 'a.pdf', size: 3, content_type: 'application/pdf', inode: 'aaaa0001:11', modified_at: '2026-11-29T08:00:00Z'},
                    {path: '/Scans/b.txt', name: 'b.txt', size: 5, content_type: 'text/plain', inode: 'aaaa0001:12'},
                ],
            },
        });
        expect(full.status).toBe(200);
        expect(full.body.upserted).toBe(2);
        const byPath = Object.fromEntries(full.body.files.map((it: Json) => [it.path, it]));
        expect(byPath['/Scans/2026/a.pdf'].deviceFileIno).toBe('aaaa0001:11');
        fileA = byPath['/Scans/2026/a.pdf'].fileId;

        const {body: bridge} = await call('GET', `/bridges/${claim.id}`);
        const folder = bridge.folder;
        const listed = await call('GET', `/files?path=${encodeURIComponent(`${folder}Scans/`)}`);
        expect(listed.body.items.map((it: Json) => it.name)).toEqual(['b.txt']);
        expect(listed.body.subfolders.map((it: Json) => [it.name, it.files])).toEqual([['2026', 1]]);
        expect(listed.body.bridge.id).toBe(claim.id);

        const top = await call('GET', `/files?path=${encodeURIComponent(folder)}`);
        expect(top.body.subfolders.map((it: Json) => it.name)).toEqual(['Scans']);

        // Renamed on disk: the same identity at a new path.
        const renamed = await call('POST', '/bridges/sync', {
            admin: false,
            headers: bridgeAuth,
            body: {mode: 'incremental', files: [{path: '/Scans/2026/a-renamed.pdf', name: 'a-renamed.pdf', size: 3, content_type: 'application/pdf', inode: 'aaaa0001:11'}]},
        });
        expect(renamed.body.files).toEqual([{path: '/Scans/2026/a-renamed.pdf', deviceFileIno: 'aaaa0001:11', fileId: fileA}]);

        const removed = await call('POST', '/bridges/sync', {admin: false, headers: bridgeAuth, body: {mode: 'incremental', files: [], deleted: ['aaaa0001:12']}});
        expect(removed.body.deleted).toBe(1);

        const searched = await call('GET', `/files?search=RENAMED&bridge_id=${claim.id}`);
        expect(searched.body.items.map((it: Json) => it.id)).toEqual([fileA]);
    });

    it('signs links the bridge can check', async () => {
        const {body: file} = await call('GET', `/files/${fileA}`);
        expect(file.bridge_path).toBe('/Scans/2026/a-renamed.pdf');
        const url = new URL(file.url);
        expect(url.origin).toBe(BASE_URL);
        expect(url.pathname).toBe('/files');
        const path = url.searchParams.get('path')!;
        const expires = url.searchParams.get('expires')!;
        const userId = url.searchParams.get('user_id')!;
        expect(path).toBe('/Scans/2026/a-renamed.pdf');
        expect(Number(expires) - Date.now() / 1000).toBeGreaterThan(3500);
        expect(userId).toBe('admin');
        const sig = createHmac('sha256', claim.signing_key).update(`${path}|${expires}|${userId}`).digest('hex');
        expect(url.searchParams.get('sig')).toBe(sig);
        expect(new URL(file.download_url).searchParams.get('download')).toBe('1');
    });

    it('refuses commands while the bridge has no socket', async () => {
        const {status, body} = await call('PATCH', `/files/${fileA}`, {body: {name: 'x.pdf'}});
        expect(status).toBe(409);
        expect(body.code).toBe('bridge.offline');
    });

    it('refuses a socket with wrong credentials', async () => {
        const bad = io(`${API}/bridges`, {
            transports: ['websocket'],
            reconnection: false,
            extraHeaders: {'x-device-type': 'bridge', 'x-organization-id': claim.organizationId, Authorization: `${claim.client_id}:${'y'.repeat(32)}`},
        });
        const error = await new Promise<Error>(resolve => bad.on('connect_error', resolve));
        expect(error.message).toBe('unauthorized');
        bad.disconnect();
    });

    it('connects the bridge socket', async () => {
        socket = io(`${API}/bridges`, {
            transports: ['websocket'],
            reconnection: false,
            extraHeaders: {'x-device-type': 'bridge', 'x-organization-id': claim.organizationId, Authorization: `${claim.client_id}:${claim.client_secret}`},
        });
        socket.on('command', (command: Json, ack: (answer: unknown) => void) => {
            received.push(command);
            ack(answer(command));
        });
        await new Promise<void>((resolve, reject) => {
            socket!.on('connect', resolve);
            socket!.on('connect_error', reject);
        });
        socket.emit('health', {uptime: 1});
    });

    it('renames a file through a command, then the row', async () => {
        const {status, body} = await call('PATCH', `/files/${fileA}`, {body: {name: 'renamed-from-crm.pdf'}});
        expect(status).toBe(200);
        expect(body.name).toBe('renamed-from-crm.pdf');
        const command = received.at(-1);
        expect(command.type).toBe('move');
        expect(command.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(command.moves).toEqual([{from: '/Scans/2026/a-renamed.pdf', to: '/Scans/2026/renamed-from-crm.pdf'}]);
    });

    it('keeps the row when the bridge refuses', async () => {
        answer = command => ({items: command.moves.map((m: Json) => ({path: m.from, ok: false, error: 'exists'}))});
        const {status, body} = await call('PATCH', `/files/${fileA}`, {body: {name: 'taken.pdf'}});
        expect(status).toBe(409);
        expect(body.code).toBe('file.bridge-exists');
        expect((await call('GET', `/files/${fileA}`)).body.name).toBe('renamed-from-crm.pdf');
        answer = command => ({
            items: (command.type === 'move' ? command.moves.map((m: Json) => m.from) : command.paths).map((path: string) => ({path, ok: true})),
        });
    });

    it('keeps files in their bridge and synced folder', async () => {
        const {body: bridge} = await call('GET', `/bridges/${claim.id}`);
        const outside = await call('PATCH', `/files/${fileA}`, {body: {path: '/Elsewhere/'}});
        expect(outside.body.code).toBe('file.bridge-outside');
        const other = await call('PATCH', `/files/${fileA}`, {body: {path: `${bridge.folder}Other/`}});
        expect(other.body.code).toBe('file.bridge-other-folder');
        const synced = await call('PATCH', '/files/folders', {body: {path: `${bridge.folder}Scans/`, name: 'X'}});
        expect(synced.body.code).toBe('file.bridge-synced-folder');
    });

    it('moves a folder through a command', async () => {
        const {body: bridge} = await call('GET', `/bridges/${claim.id}`);
        const {status, body} = await call('PATCH', '/files/folders', {body: {path: `${bridge.folder}Scans/2026/`, name: '2026-done'}});
        expect(status).toBe(200);
        expect(body.updated).toEqual([fileA]);
        expect(received.at(-1).moves).toEqual([{from: '/Scans/2026', to: '/Scans/2026-done', dir: true}]);
        expect((await call('GET', `/files/${fileA}`)).body.path).toBe(`${bridge.folder}Scans/2026-done/`);
    });

    it('deletes a file through a command, then the row', async () => {
        const {status, body} = await call('DELETE', `/files/${fileA}`);
        expect(status).toBe(200);
        expect(body.deleted).toEqual([fileA]);
        expect(received.at(-1)).toMatchObject({type: 'delete', paths: ['/Scans/2026-done/renamed-from-crm.pdf']});
        expect((await call('GET', `/files/${fileA}`)).status).toBe(404);
    });

    it('renames the bridge: its folder in Files follows', async () => {
        const name = `e2e renamed ${Date.now()}`;
        const {status, body} = await call('PATCH', `/bridges/${claim.id}`, {body: {name}});
        expect(status).toBe(200);
        expect(body.name).toBe(name);
        expect(body.folder).toBe(`/${name}/`);
    });

    it('deletes the bridge and drops its socket', async () => {
        const disconnected = new Promise<void>(resolve => socket!.on('disconnect', () => resolve()));
        const {status, body} = await call('DELETE', `/bridges/${claim.id}`);
        expect(status).toBe(200);
        expect(body.deleted).toEqual([claim.id]);
        await disconnected;
        expect((await call('GET', `/bridges/${claim.id}`)).status).toBe(404);
        const beat = await call('POST', '/bridges/heartbeat', {admin: false, headers: bridgeAuth, body: {version: '1.2.3'}});
        expect(beat.status).toBe(404);
    });
});

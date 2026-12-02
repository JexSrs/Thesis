import {describe, expect, it} from 'vitest';
import {bridgeBase, bridgeSignature, signBridgeUrl, SIGNED_URL_TTL} from '../../src/endpoints/files/utils/sign';

// Vectors checked against the agent's own verifier (bridge/internal/httpx.VerifyHMAC, Go), which accepts both.
// The first uses the key and user of bridge/internal/httpx/httpx_test.go.
const VECTORS = [
    {
        key: 'bridge-token-secret',
        path: '/patients/scan.pdf',
        expires: '4102444800',
        user: 'user_123',
        sig: 'fcada20b41624948817cace82cf18df6bc9f747e864e207315350944d3b03b9f',
    },
    {
        key: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
        path: '/Scans/2026/a b+ά.pdf',
        expires: '4102444800',
        user: 'admin',
        sig: '0048d1871f578f87a697a4064b044f22016ecf34c5c14c912d58baa8926a317c',
    },
];

describe('bridgeSignature', () => {
    it.each(VECTORS)('signs $path as the agent expects', v => {
        expect(bridgeSignature(v.path, v.expires, v.user, v.key)).toBe(v.sig);
    });

    it('changes with every signed input', () => {
        const v = VECTORS[0];
        expect(bridgeSignature('/patients/other.pdf', v.expires, v.user, v.key)).not.toBe(v.sig);
        expect(bridgeSignature(v.path, '4102444801', v.user, v.key)).not.toBe(v.sig);
        expect(bridgeSignature(v.path, v.expires, 'user_999', v.key)).not.toBe(v.sig);
        expect(bridgeSignature(v.path, v.expires, v.user, 'other-key')).not.toBe(v.sig);
    });
});

describe('signBridgeUrl', () => {
    const v = VECTORS[1];
    const now = (Number(v.expires) - SIGNED_URL_TTL) * 1000;

    it('builds <base>/files?path&expires&user_id&sig, valid for an hour', () => {
        const url = new URL(signBridgeUrl({base: 'http://192.168.1.50:6789', path: v.path, userId: v.user, signingKey: v.key, now}));
        expect(url.origin).toBe('http://192.168.1.50:6789');
        expect(url.pathname).toBe('/files');
        expect(url.searchParams.get('path')).toBe(v.path);
        expect(url.searchParams.get('expires')).toBe(v.expires);
        expect(url.searchParams.get('user_id')).toBe(v.user);
        expect(url.searchParams.get('sig')).toBe(v.sig);
        expect(url.searchParams.has('download')).toBe(false);
    });

    it('adds download=1 outside the signature', () => {
        const url = new URL(signBridgeUrl({base: 'https://x', path: v.path, userId: v.user, signingKey: v.key, now, download: true}));
        expect(url.searchParams.get('download')).toBe('1');
        expect(url.searchParams.get('sig')).toBe(v.sig);
    });
});

describe('bridgeBase', () => {
    it('prefers the HTTPS address and drops trailing slashes', () => {
        expect(bridgeBase({base_url: 'http://192.168.1.50:6789', tls_base_url: 'https://192-168-1-50.abc.lan.curifyapp.com:6789/'}))
            .toBe('https://192-168-1-50.abc.lan.curifyapp.com:6789');
        expect(bridgeBase({base_url: 'http://192.168.1.50:6789'})).toBe('http://192.168.1.50:6789');
    });

    it('is null without a usable address', () => {
        expect(bridgeBase(null)).toBeNull();
        expect(bridgeBase({})).toBeNull();
        expect(bridgeBase({base_url: 'ftp://x'})).toBeNull();
    });
});

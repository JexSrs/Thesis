import {createHmac} from 'node:crypto';

/** How long a link to a bridge's file works. */
export const SIGNED_URL_TTL = 60 * 60;

/** The address the bridge serves its files on, from its last heartbeat: HTTPS when it has its certificate, else HTTP. */
export function bridgeBase(ping: {tls_base_url?: string; base_url?: string} | null | undefined) {
    const base = (ping?.tls_base_url || ping?.base_url)?.replace(/\/+$/, '');
    return base && /^https?:\/\//.test(base) ? base : null;
}

/**
 * The signature the bridge checks (its `httpx.VerifyHMAC`): hex HMAC-SHA256, keyed by the bridge's signing key as
 * text, over `path|expires|user_id`.
 */
export function bridgeSignature(path: string, expires: string, userId: string, signingKey: string) {
    return createHmac('sha256', signingKey).update(`${path}|${expires}|${userId}`).digest('hex');
}

/**
 * A link straight to a file on its bridge, over the local network, signed for `ttl` seconds:
 * `<base>/files?path&expires&user_id&sig[&download=1]`. `path` is the file on the bridge (`/Scans/a.pdf`).
 */
export function signBridgeUrl(params: {base: string; path: string; userId: string; signingKey: string; now?: number; ttl?: number; download?: boolean}) {
    const now = params.now ?? Date.now();
    const expires = String(Math.floor(now / 1000) + (params.ttl ?? SIGNED_URL_TTL));
    const sig = bridgeSignature(params.path, expires, params.userId, params.signingKey);
    const query = new URLSearchParams({path: params.path, expires, user_id: params.userId, sig});
    if (params.download) query.set('download', '1');
    return `${params.base}/files?${query}`;
}

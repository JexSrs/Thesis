import {createHash, timingSafeEqual} from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Whether `presented` is the admin token, compared in constant time. */
export function isAdminToken(presented: string | undefined | null, token: string) {
    if (!presented || !token) return false;
    return timingSafeEqual(digest(presented), digest(token));
}

/** The token of an `Authorization: Bearer <token>` header. */
export function bearer(header: unknown) {
    if (typeof header !== 'string') return null;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match ? match[1].trim() : null;
}

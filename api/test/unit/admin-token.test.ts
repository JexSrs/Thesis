import {describe, expect, it} from 'vitest';
import {bearer, isAdminToken} from '../../src/shared/auth/admin-token';

describe('admin token', () => {
    it('reads a bearer header', () => {
        expect(bearer('Bearer abc')).toBe('abc');
        expect(bearer('bearer   abc ')).toBe('abc');
        expect(bearer('Basic abc')).toBeNull();
        expect(bearer(undefined)).toBeNull();
    });

    it('accepts only the token itself', () => {
        expect(isAdminToken('a-long-enough-token', 'a-long-enough-token')).toBe(true);
        expect(isAdminToken('a-long-enough-tokem', 'a-long-enough-token')).toBe(false);
        expect(isAdminToken('', 'a-long-enough-token')).toBe(false);
        expect(isAdminToken(null, 'a-long-enough-token')).toBe(false);
    });
});

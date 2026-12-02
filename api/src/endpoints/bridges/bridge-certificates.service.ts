import {Injectable, Logger} from '@nestjs/common';
import {eq, inArray, isNull, lt, or, sql} from 'drizzle-orm';
import {drizzledb} from '../../database';
import {Bridge} from '../../database/schemas';
import {environment} from '../../environment';
import {AcmeService, TAcmeStep, WildcardCertResult} from '../../services/acme/acme.service';
import {RedisService} from '../../services/redis/redis.service';
import {UsersSocket} from '../users/sockets/users.socket';
import {THeartbeat} from './dto/heartbeat.dto';

export const CertificateStatus = ['off', 'waiting', 'issuing', 'issued', 'failed'] as const;
export type TCertificateStatus = typeof CertificateStatus[number];

/** A bridge's certificate as its reads tell it. `installed`: the bridge's last heartbeat carries its fingerprint. */
export type TBridgeCertificate = {
    status: TCertificateStatus;
    not_after: Date | null;
    installed: boolean;
    error: string | null;
    retry_at: string | null;
};

type TIssuing = {id: string; since: string};
type TFailure = {id: string; error: string; at: string; retry_at: string};

// Issuing waits up to a minute for DNS, then for Let's Encrypt, and gives up at ISSUE_LIMIT: the lock outlasts it,
// so a bridge never reads as being issued for longer than an issuance can take.
const ISSUING_FOR = 5 * 60;
const ISSUE_LIMIT = 4 * 60 * 1000;
const RETRY_AFTER = 6 * 60 * 60;

const STEP_TEXT: Record<TAcmeStep, string> = {
    delegation: 'checking that its zone is delegated',
    account: "registering with Let's Encrypt",
    order: 'ordering the certificate',
    challenge: 'publishing the DNS challenge to opendns',
    dns: 'waiting for the DNS challenge to show in public DNS',
    validation: "waiting for Let's Encrypt to check the challenge",
};

class IssueTimeout extends Error {
    constructor(step: TAcmeStep) {
        super(`timed out after ${ISSUE_LIMIT / 60_000} minutes ${STEP_TEXT[step]}`);
    }
}

const issuingKey = (id: string) => `bridges:acme:issuing:${id}`;
const failedKey = (id: string) => `bridges:acme:failed:${id}`;

const rowFields = {
    id: Bridge.id,
    subdomain: Bridge.subdomain,
    tls_domain: Bridge.tls_domain,
    tls_fingerprint: Bridge.tls_fingerprint,
    tls_not_after: Bridge.tls_not_after,
};
type TCertificateRow = {id: string; subdomain: string | null; tls_domain: string | null; tls_fingerprint: string | null; tls_not_after: Date | null};

/**
 * Bridges' certificates, issued in the background: on claiming, on a retry and by the hourly cron, never twice at
 * once for a bridge (a lock in Redis). Each issuance ends announced on `/users`, done or failed. Off unless
 * `BRIDGE_TLS_ENABLED` is true and opendns's admin API is set: bridges then serve plain HTTP on the LAN.
 */
@Injectable()
export class BridgeCertificates {
    private readonly logger = new Logger(BridgeCertificates.name);

    constructor(
        private readonly acmeService: AcmeService,
        private readonly redis: RedisService,
        private readonly userSocket: UsersSocket,
    ) {
    }

    static get enabled() {
        return environment.BRIDGE_TLS_ENABLED && !!environment.OPENDNS_ADMIN_URL;
    }

    /** None yet, or one that runs out within `BRIDGE_TLS_RENEW_DAYS`. */
    static due(row: Pick<TCertificateRow, 'tls_fingerprint' | 'tls_not_after'>) {
        return !row.tls_fingerprint || !row.tls_not_after || row.tls_not_after.getTime() < Date.now() + environment.BRIDGE_TLS_RENEW_DAYS * 24 * 3600 * 1000;
    }

    /** Starts issuing in the background when the bridge needs it, a failure's wait set aside; answers at once. */
    async start(bridgeId: string) {
        if (!BridgeCertificates.enabled) return;
        const [row] = await drizzledb.select(rowFields).from(Bridge).where(eq(Bridge.id, bridgeId));
        if (!row || !BridgeCertificates.due(row)) return;

        await this.redis.del(failedKey(row.id));
        if (!await this.lock(row.id)) return;
        void this.issue(row);
    }

    /** Issues, one at a time, for every bridge that needs it and isn't waiting out a failure. */
    async issueDue() {
        const due = new Date(Date.now() + environment.BRIDGE_TLS_RENEW_DAYS * 24 * 3600 * 1000);
        const rows = await drizzledb
            .select(rowFields)
            .from(Bridge)
            .where(or(isNull(Bridge.tls_fingerprint), isNull(Bridge.tls_not_after), lt(Bridge.tls_not_after, due)));

        let issued = 0;
        let failed = 0;
        for (const row of rows) {
            if (await this.redis.get(failedKey(row.id))) continue;
            if (!await this.lock(row.id)) continue;
            if (await this.issue(row)) issued++;
            else failed++;
        }
        return {issued, failed};
    }

    /** Where each bridge's certificate is at, by id. */
    async describe(ids: string[], pings: THeartbeat[]): Promise<Record<string, TBridgeCertificate>> {
        if (!ids.length) return {};
        const [rows, issuing, failures] = await Promise.all([
            drizzledb.select(rowFields).from(Bridge).where(inArray(Bridge.id, ids)),
            this.redis.mget<TIssuing>(ids.map(issuingKey)),
            this.redis.mget<TFailure>(ids.map(failedKey)),
        ]);

        const result: Record<string, TBridgeCertificate> = {};
        for (const row of rows) {
            const failure = failures.find(it => it.id === row.id);
            const ping = pings.find(it => it.id === row.id);
            const issued = !!row.tls_fingerprint;
            result[row.id] = {
                // Issued stays issued while its renewal fails: the error says so beside it.
                status: issuing.some(it => it.id === row.id) ? 'issuing' : issued ? 'issued' : failure ? 'failed' : BridgeCertificates.enabled ? 'waiting' : 'off',
                not_after: row.tls_not_after,
                installed: issued && ping?.tls_fingerprint === row.tls_fingerprint,
                error: failure?.error ?? null,
                retry_at: failure?.retry_at ?? null,
            };
        }
        return result;
    }

    private lock(bridgeId: string) {
        return this.redis.setIfAbsent(issuingKey(bridgeId), {id: bridgeId, since: new Date().toISOString()} satisfies TIssuing, ISSUING_FOR);
    }

    /** The caller holds the lock; it is let go here. Answers whether a certificate was issued. */
    private async issue(row: TCertificateRow) {
        const subdomain = row.subdomain ?? row.id.replace(/-/g, '');
        const tlsDomain = row.tls_domain ?? environment.BRIDGE_TLS_DOMAIN;
        let step: TAcmeStep = 'delegation';
        const issuing = this.acmeService.issueWildcardCert(subdomain, tlsDomain, it => step = it);
        let timer: NodeJS.Timeout | undefined;
        try {
            const cert = await Promise.race([
                issuing,
                new Promise<never>((_, reject) => timer = setTimeout(() => reject(new IssueTimeout(step)), ISSUE_LIMIT)),
            ]);
            await this.save(row.id, subdomain, tlsDomain, cert);
            return true;
        } catch (e) {
            if (e instanceof IssueTimeout) {
                // Let's Encrypt may still answer: a certificate it issues late is kept rather than wasted.
                issuing
                    .then(cert => this.save(row.id, subdomain, tlsDomain, cert))
                    .then(() => this.announce(row))
                    .catch(() => undefined);
            }
            this.logger.error(`certificate issuance failed for bridge ${row.id}`, (e as Error)?.stack);
            const now = Date.now();
            await this.redis.set(failedKey(row.id), {
                id: row.id,
                error: String((e as Error)?.message ?? e).split('\n')[0].slice(0, 300),
                at: new Date(now).toISOString(),
                retry_at: new Date(now + RETRY_AFTER * 1000).toISOString(),
            } satisfies TFailure, RETRY_AFTER);
            return false;
        } finally {
            clearTimeout(timer);
            await this.redis.del(issuingKey(row.id));
            this.announce(row);
        }
    }

    private async save(bridgeId: string, subdomain: string, tlsDomain: string, cert: WildcardCertResult) {
        await drizzledb.update(Bridge)
            .set({
                subdomain,
                tls_domain: tlsDomain,
                tls_cert_pem: cert.certPem,
                tls_key_pem: cert.keyPem,
                tls_fingerprint: cert.fingerprint,
                tls_not_after: cert.notAfter,
                updated_at: sql`${Bridge.updated_at}`,
            })
            .where(eq(Bridge.id, bridgeId));
        await this.redis.del(failedKey(bridgeId));
        this.logger.log(`certificate issued for bridge ${bridgeId}`);
    }

    /** Its end, done or failed: an open panel reads the bridge again. */
    private announce(row: TCertificateRow) {
        this.userSocket.notifyReload({table: 'bridge.bridge', event: 'updated', ids: [row.id]});
    }
}

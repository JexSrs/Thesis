import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import * as acme from 'acme-client';
import {X509Certificate} from 'node:crypto';
import {Resolver} from 'node:dns/promises';
import {OpendnsService} from './opendns.service.js';
import {environment} from '../../environment.js';
import {Exception} from '../../shared/exceptions/exception.js';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum.js';
import {drizzledb} from '../../database/index.js';
import {ACMEAccount} from '../../database/schemas/index.js';
import {eq} from 'drizzle-orm';

/** Where an issuance is, for a time limit to say what it was waiting on. */
export type TAcmeStep = 'delegation' | 'account' | 'order' | 'challenge' | 'dns' | 'validation';

export type WildcardCertResult = {
    certPem: string;
    keyPem: string;
    fingerprint: string;
    notAfter: Date;
};

@Injectable()
export class AcmeService {
    private readonly logger = new Logger(AcmeService.name);

    constructor(private readonly opendns: OpendnsService) {}

    async issueWildcardCert(subdomain: string, tlsDomain: string, onStep: (step: TAcmeStep) => void = () => undefined): Promise<WildcardCertResult> {
        if (!environment.BRIDGE_TLS_ENABLED) {
            throw new Exception('secure addresses for bridges are not available', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.BRIDGE.ACME_NOT_CONFIGURED);
        }

        if (!environment.OPENDNS_ADMIN_URL) {
            throw new Exception('secure addresses for bridges are not available', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.BRIDGE.ACME_NOT_CONFIGURED);
        }

        const fqdnApex = `${subdomain}.${tlsDomain}`;
        const fqdnWild = `*.${fqdnApex}`;
        const fqdnChall = `_acme-challenge.${fqdnApex}`;

        onStep('delegation');
        await this.assertDelegated(tlsDomain);

        onStep('account');
        const accountKeyPem = await this.getOrCreateAccountKey(environment.ACME_DIRECTORY_URL);
        const client = new acme.Client({
            directoryUrl: environment.ACME_DIRECTORY_URL,
            accountKey: Buffer.from(accountKeyPem),
        });

        await client.createAccount({
            termsOfServiceAgreed: true,
            contact: [`mailto:${environment.ACME_CONTACT_EMAIL}`],
        });

        // Wildcard-only SAN: the bridge is only ever reached via
        // <ip-with-dashes>.<sub>.<zone>, never via the apex. Adding the apex
        // would require a second TXT at the same _acme-challenge name with a
        // different value, and the opendns admin server's TXT-merge behavior
        // isn't relied upon here.
        onStep('order');
        const [certKey, csr] = await acme.crypto.createCsr({
            commonName: fqdnWild,
            altNames: [fqdnWild],
        });

        const certPem = await client.auto({
            csr,
            email: environment.ACME_CONTACT_EMAIL,
            termsOfServiceAgreed: true,
            challengePriority: ['dns-01'],
            challengeCreateFn: async (_authz, _challenge, keyAuthorization) => {
                onStep('challenge');
                await this.opendns.setChallenge(fqdnChall, keyAuthorization, 60);
                onStep('dns');
                await this.waitForDnsPropagation(fqdnChall, keyAuthorization);
                onStep('validation');
            },
            challengeRemoveFn: async (_authz, _challenge, keyAuthorization) => {
                await this.opendns.deleteChallenge(fqdnChall, keyAuthorization);
            },
        });

        const keyPem = certKey.toString();
        const cert = new X509Certificate(certPem);
        const fingerprint = cert.fingerprint256.replace(/:/g, '').toLowerCase();
        const notAfter = new Date(cert.validTo);

        this.logger.log(`wildcard cert issued for ${fqdnWild} (fp ${fingerprint.slice(0, 16)}…, expires ${notAfter.toISOString()})`);

        return {certPem, keyPem, fingerprint, notAfter};
    }

    private async getOrCreateAccountKey(directoryUrl: string): Promise<string> {
        const [existing] = await drizzledb
            .select()
            .from(ACMEAccount)
            .where(eq(ACMEAccount.directory_url, directoryUrl));

        if (existing) return existing.account_key_pem;

        const keyPem = (await acme.crypto.createPrivateKey()).toString();
        
        // Concurrent first-issuance safety: if two pods race the initial create,
        // upsert with conflict on directoryUrl picks a winner deterministically.
        const [winning] = await drizzledb.insert(ACMEAccount).values({
            directory_url: directoryUrl,
            account_key_pem: keyPem,
        })
        .onConflictDoUpdate({
            target: [ACMEAccount.directory_url],
            set: {
                account_key_pem: keyPem,
            },
            where: eq(ACMEAccount.directory_url, directoryUrl),
        })
        .returning();

        return winning.account_key_pem;
    }

    /**
     * Let's Encrypt reads the challenge from the zone's own nameservers, found through public DNS: a zone nobody
     * delegated, or whose nameserver doesn't answer, fails every time after a minute's wait. Said at once instead;
     * a resolver that can't be asked doesn't hold issuing up.
     */
    private async assertDelegated(zone: string) {
        const resolver = new Resolver({timeout: 5_000, tries: 2});
        resolver.setServers(['1.1.1.1', '8.8.8.8']);
        try {
            if ((await resolver.resolveNs(zone)).length) return;
        } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            if (code === 'ESERVFAIL') throw new Error(`${zone}'s nameserver doesn't answer public DNS, so Let's Encrypt can't read the challenge`);
            if (code !== 'ENOTFOUND' && code !== 'ENODATA') {
                this.logger.warn(`could not check that ${zone} is delegated: ${(e as Error).message}`);
                return;
            }
        }
        throw new Error(`${zone} isn't delegated: public DNS has no nameserver for it, so Let's Encrypt can't read the challenge`);
    }

    private async waitForDnsPropagation(fqdn: string, expected: string, maxMs = 60_000) {
        const resolver = new Resolver();
        resolver.setServers(['1.1.1.1', '8.8.8.8']);

        const deadline = Date.now() + maxMs;
        while (Date.now() < deadline) {
            try {
                const records = (await resolver.resolveTxt(fqdn)).flat();
                if (records.some(r => r === expected)) return;
            } catch {
                // NXDOMAIN until propagated — keep polling
            }
            
            await new Promise(r => setTimeout(r, 3000));
        }
        
        this.logger.warn(`DNS-01 propagation timeout for ${fqdn} — letting LE retry`);
    }
}

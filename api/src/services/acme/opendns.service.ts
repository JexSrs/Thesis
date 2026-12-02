import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import {environment} from '../../environment';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum';
import {Exception} from '../../shared/exceptions/exception';

/** opendns's admin API: publishes and removes the `_acme-challenge` TXT records, behind a Bearer token. */
@Injectable()
export class OpendnsService {
    private readonly logger = new Logger(OpendnsService.name);

    private ensureConfigured() {
        if (!environment.OPENDNS_ADMIN_URL) {
            throw new Exception('secure addresses for bridges are not available', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.BRIDGE.UNREACHABLE);
        }
    }

    private async call(method: 'POST' | 'DELETE', body: object) {
        const url = `${environment.OPENDNS_ADMIN_URL.replace(/\/+$/, '')}/acme-challenge`;
        const response = await fetch(url, {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(environment.OPENDNS_ADMIN_TOKEN ? {Authorization: `Bearer ${environment.OPENDNS_ADMIN_TOKEN}`} : {}),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`opendns answered HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }

    async setChallenge(fqdn: string, value: string, ttl = 120) {
        this.ensureConfigured();

        try {
            await this.call('POST', {fqdn, value, ttl});
        } catch (err) {
            this.logger.error(`opendns setChallenge failed for ${fqdn}: ${(err as Error).message}`);
            throw err;
        }
    }

    async deleteChallenge(fqdn: string, value: string) {
        this.ensureConfigured();

        try {
            await this.call('DELETE', {fqdn, value});
        } catch (err) {
            // Best-effort cleanup; never block issuance success on cleanup failure.
            this.logger.warn(`opendns deleteChallenge failed for ${fqdn}: ${(err as Error).message}`);
        }
    }
}

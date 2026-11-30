import {HttpStatus, Injectable, Logger} from '@nestjs/common';
import axios, {AxiosInstance} from 'axios';
import {environment} from '../../environment.js';
import {Exception} from '../../shared/exceptions/exception.js';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum.js';

@Injectable()
export class OpendnsService {
    private readonly logger = new Logger(OpendnsService.name);
    private readonly http: AxiosInstance;

    constructor() {
        const token = environment.OPENDNS_ADMIN_TOKEN;
        
        this.http = axios.create({
            baseURL: environment.OPENDNS_ADMIN_URL || undefined,
            timeout: 10_000,
            headers: token ? {Authorization: `Bearer ${token}`} : {},
        });
    }

    private ensureConfigured() {
        if (!environment.OPENDNS_ADMIN_URL) {
            throw new Exception('secure addresses for bridges are not available', HttpStatus.SERVICE_UNAVAILABLE, ErrorCodes.BRIDGE.UNREACHABLE);
        }
    }

    async setChallenge(fqdn: string, value: string, ttl = 120) {
        this.ensureConfigured();

        try {
            await this.http.post('/acme-challenge', {fqdn, value, ttl});
        } catch (err) {
            this.logger.error(`opendns setChallenge failed for ${fqdn}: ${(err as Error).message}`);
            throw err;
        }
    }

    async deleteChallenge(fqdn: string, value: string) {
        this.ensureConfigured();

        try {
            await this.http.delete('/acme-challenge', {data: {fqdn, value}});
        } catch (err) {
            // Best-effort cleanup; never block issuance success on cleanup failure.
            this.logger.warn(`opendns deleteChallenge failed for ${fqdn}: ${(err as Error).message}`);
        }
    }
}

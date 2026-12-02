import {Injectable, Logger} from '@nestjs/common';
import {Cron, CronExpression} from '@nestjs/schedule';
import {BridgeCertificates} from '../bridge-certificates.service';

@Injectable()
export class BridgesCron {
    private readonly logger = new Logger(BridgesCron.name);
    private running = false;

    constructor(
        private readonly certificates: BridgeCertificates,
    ) {
    }

    /** Certificates for bridges that have none yet or whose own runs out soon; the heartbeat hands them over. */
    @Cron(CronExpression.EVERY_HOUR)
    async renewCertificates() {
        if (!BridgeCertificates.enabled || this.running) return;
        this.running = true;
        try {
            const {issued, failed} = await this.certificates.issueDue();
            if (issued || failed) this.logger.log(`bridge certificates: ${issued} issued, ${failed} failed`);
        } catch (e) {
            this.logger.error('certificate renewal failed', (e as Error)?.stack);
        } finally {
            this.running = false;
        }
    }
}

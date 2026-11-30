import {Injectable, Logger, Scope} from '@nestjs/common';
import {Cron, CronExpression} from "@nestjs/schedule";
import {Bridge} from "../../../database/schemas/index.js";
import {CronTrace} from "../../../services/audit/other/cron-trace.service.js";
import {cleanupOpensearch, syncOpensearch} from "../../../services/opensearch/utils.js";
import {Slot} from "../../../shared/decorators/slot.decorator.js";
import {OPENSEARCH_CRON} from "../../../shared/utils/time.js";
import {BridgeCertificates} from "../bridge-certificates.service.js";
import {BridgeTransformer} from "../transformers/bridge.transformer.js";

@Injectable({scope: Scope.DEFAULT})
export class BridgesCron {
    private readonly logger = new Logger(BridgesCron.name);

    constructor(
        private readonly certificates: BridgeCertificates,
    ) {
    }

    @Cron(OPENSEARCH_CRON)
    @Slot('OS__BRIDGES_SYNC')
    private async opensearch(trace: CronTrace) {
        trace.resource('opensearch');
        trace.resource('bridge.bridge');

        await syncOpensearch(Bridge, 'bridge.bridge', BridgeTransformer);
        await cleanupOpensearch('bridge.bridge', Bridge);
    }

    /** Certificates for bridges that have none yet or whose own runs out soon; the heartbeat hands them over. */
    @Cron(CronExpression.EVERY_HOUR)
    @Slot('BRIDGES_TLS_RENEW')
    private async renewCertificates(trace: CronTrace) {
        if (!BridgeCertificates.enabled) return;
        trace.resource('bridge.bridge');

        const {issued, failed} = await this.certificates.issueDue();
        if (issued || failed) this.logger.log(`bridge certificates: ${issued} issued, ${failed} failed`);
    }
}

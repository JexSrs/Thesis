import {Injectable, Logger, Scope} from '@nestjs/common';
import {Cron} from '@nestjs/schedule';
import {File} from '../../../database/schemas/index.js';
import {CronTrace} from "../../../services/audit/other/cron-trace.service.js";
import {cleanupOpensearch, syncOpensearch} from "../../../services/opensearch/utils.js";
import {Slot} from "../../../shared/decorators/slot.decorator.js";
import {OPENSEARCH_CRON} from "../../../shared/utils/time.js";
import {FileTransformer} from "../transformers/file.transformer.js";

@Injectable({scope: Scope.DEFAULT})
export class FilesCron {
    private readonly logger = new Logger(FilesCron.name);

    // … (the crons for uploaded files, their storage buckets and their sizes, omitted)

    /**
     * Search: the rows changed since the last run (by `updated_at`) go to OpenSearch, and the documents of rows that are
     * gone are removed. A bridge's sync writes only Postgres; its files reach the index here, every three hours
     * (`OPENSEARCH_CRON`).
     */
    @Cron(OPENSEARCH_CRON)
    @Slot('OS_FILES_SYNC')
    private async opensearch(trace: CronTrace) {
        trace.resource('opensearch');
        trace.resource('file.file');

        await syncOpensearch(File, 'file.file', FileTransformer);
        await cleanupOpensearch('file.file', File);
    }
}

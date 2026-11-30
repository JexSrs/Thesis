import {Module} from '@nestjs/common';
import {AcmeModule} from '../../services/acme/acme.module.js';
import {RequestTrace} from '../../services/audit/other/request-trace.service.js';
import {AuthzModule} from "../../services/authz/authz.module.js";
import {CacheModule} from "../../services/cache/cache.module.js";
import {BridgeCertificates} from './bridge-certificates.service.js';
import {BridgesController} from './bridges.controller.js';
import {BridgesService} from './bridges.service.js';
import {BridgesCron} from './crons/bridges.cron.js';
import {UsersModule} from '../users/users.module.js';
import {FilesModule} from '../files/files.module.js';
import {BridgeCommandsModule} from './sockets/bridge-commands.module.js';
import {BridgesSocket} from './sockets/bridge.socket.js';

@Module({
    imports: [CacheModule, AuthzModule, AcmeModule, UsersModule, FilesModule, BridgeCommandsModule],
    controllers: [
        BridgesController,
    ],
    providers: [
        BridgesService,
        BridgeCertificates,

        BridgesCron,
        BridgesSocket,

        RequestTrace,
    ],
    exports: [
        BridgesService,
    ],
})
export class BridgesModule {
}

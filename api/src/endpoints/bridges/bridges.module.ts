import {Module} from '@nestjs/common';
import {AcmeModule} from '../../services/acme/acme.module';
import {UsersModule} from '../users/users.module';
import {BridgeCertificates} from './bridge-certificates.service';
import {BridgesController} from './bridges.controller';
import {BridgesService} from './bridges.service';
import {BridgesCron} from './crons/bridges.cron';
import {BridgeCommandsModule} from './sockets/bridge-commands.module';
import {BridgesSocket} from './sockets/bridge.socket';

@Module({
    imports: [AcmeModule, UsersModule, BridgeCommandsModule],
    controllers: [BridgesController],
    providers: [
        BridgesService,
        BridgeCertificates,
        BridgesCron,
        BridgesSocket,
    ],
    exports: [BridgesService],
})
export class BridgesModule {
}

import {Module} from '@nestjs/common';
import {CacheModule} from '../../../services/cache/cache.module.js';
import {BridgeCommands} from './bridge-commands.service.js';

@Module({
    imports: [CacheModule],
    providers: [BridgeCommands],
    exports: [BridgeCommands],
})
export class BridgeCommandsModule {
}

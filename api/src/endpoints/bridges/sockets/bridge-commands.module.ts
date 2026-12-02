import {Module} from '@nestjs/common';
import {BridgeCommands} from './bridge-commands.service';

@Module({
    providers: [BridgeCommands],
    exports: [BridgeCommands],
})
export class BridgeCommandsModule {
}

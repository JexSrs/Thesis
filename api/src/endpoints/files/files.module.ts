import {Module} from '@nestjs/common';
import {BridgesModule} from '../bridges/bridges.module';
import {BridgeCommandsModule} from '../bridges/sockets/bridge-commands.module';
import {UsersModule} from '../users/users.module';
import {FilesController} from './files.controller';
import {FilesService} from './files.service';

@Module({
    imports: [BridgesModule, BridgeCommandsModule, UsersModule],
    controllers: [FilesController],
    providers: [FilesService],
})
export class FilesModule {
}

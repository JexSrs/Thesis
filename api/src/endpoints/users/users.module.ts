import {Module} from '@nestjs/common';
import {UsersSocket} from './sockets/users.socket';

@Module({
    providers: [UsersSocket],
    exports: [UsersSocket],
})
export class UsersModule {
}

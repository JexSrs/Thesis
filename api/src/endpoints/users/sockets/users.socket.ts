import {Logger} from '@nestjs/common';
import {OnGatewayConnection, OnGatewayInit, WebSocketGateway, WebSocketServer} from '@nestjs/websockets';
import {Namespace, Socket} from 'socket.io';
import {environment} from '../../../environment';
import {bearer, isAdminToken} from '../../../shared/auth/admin-token';

export type TTable = 'bridge.bridge' | 'file.file';

/** What a list or panel showing these rows reads again. */
export type TResourceTypeChange = {
    table: TTable;
    event: 'created' | 'updated' | 'deleted';
    ids: string[];
};

const ROOM = 'users';

/**
 * The portal's socket (`/users`), for the holder of the admin token: `auth: {token}` in the handshake, or an
 * `Authorization: Bearer <token>` header. Bridges reach the portal through it:
 * - `data_reload` (`notifyReload`): rows changed (a bridge claimed, renamed, deleted; its heartbeat changed its version;
 *   its socket came or went; its certificate was issued; files moved or deleted);
 * - `bridge_claimed`: a pairing code was used;
 * - `bridge_sync`: a sync's progress, `started`, `progress` and `complete` with a percent.
 */
@WebSocketGateway({
    namespace: '/users',
    transports: ['websocket', 'polling'],
    cors: {origin: environment.PORTAL_ORIGIN, credentials: true},
})
export class UsersSocket implements OnGatewayInit, OnGatewayConnection {
    private readonly logger = new Logger(UsersSocket.name);

    @WebSocketServer()
    server!: Namespace;

    afterInit(server: Namespace) {
        server.use((socket, next) => {
            const token = typeof socket.handshake.auth?.token === 'string'
                ? socket.handshake.auth.token
                : bearer(socket.handshake.headers.authorization);
            if (!isAdminToken(token, environment.ADMIN_TOKEN)) return next(new Error('unauthorized'));
            next();
        });
    }

    handleConnection(socket: Socket) {
        socket.join(ROOM);
        this.logger.debug(`portal socket ${socket.id} connected`);
    }

    notifyReload(data: TResourceTypeChange | TResourceTypeChange[]) {
        this.server?.to(ROOM).emit('data_reload', Array.isArray(data) ? data : [data]);
    }

    emit(event: 'bridge_claimed' | 'bridge_sync', data: unknown) {
        this.server?.to(ROOM).emit(event, data);
    }
}

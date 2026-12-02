import {Logger} from '@nestjs/common';
import {ConnectedSocket, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer} from '@nestjs/websockets';
import {Namespace, Socket} from 'socket.io';
import {environment} from '../../../environment';
import {RedisService} from '../../../services/redis/redis.service';
import {Exception} from '../../../shared/exceptions/exception';
import {authenticateDevice, TAuthenticatedDevice} from '../../auth/device-auth';
import {UsersSocket} from '../../users/sockets/users.socket';
import {BridgeCommands} from './bridge-commands.service';

/** Which socket a bridge holds and when it was last heard on it: what "connected" is read from. */
export type TBridgeSocket = {
    id: string;
    socket: string | null;
    last_contact_time: string;
};

const SOCKET_TTL = 60 * 60 * 24 * 15; // 15 days: kept for as long as possible

/**
 * The bridges' sockets (`/bridges`). A bridge is checked once, as its socket connects (`authenticateDevice`, refused
 * as "unauthorized", which the bridge takes as a reason to wait before trying again), and joins its room
 * `bridge:<id>` then, dropping any other socket it held: one socket per bridge, so a command never waits on a
 * connection the bridge already left.
 */
@WebSocketGateway({
    namespace: '/bridges',
    transports: ['websocket', 'polling'],
    cors: {origin: environment.PORTAL_ORIGIN, credentials: true},
})
export class BridgesSocket implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
    private readonly logger = new Logger(BridgesSocket.name);

    @WebSocketServer()
    server!: Namespace;

    constructor(
        private readonly redis: RedisService,
        private readonly userSocket: UsersSocket,
        private readonly commands: BridgeCommands,
    ) {
    }

    afterInit(server: Namespace) {
        this.commands.attach(server);

        server.use((socket, next) => {
            authenticateDevice(socket.handshake?.headers as Record<string, unknown>, this.redis)
                .then(device => {
                    socket.data ??= {};
                    socket.data.device = device;
                    next();
                })
                .catch(e => {
                    // Only a refusal says "unauthorized": anything else is ours, and the bridge tries again soon.
                    if (e instanceof Exception) return next(new Error('unauthorized'));
                    this.logger.error('could not check a bridge', (e as Error)?.stack);
                    next(new Error('unavailable'));
                });
        });
    }

    async handleConnection(socket: Socket) {
        const device = socket.data?.device as TAuthenticatedDevice | undefined;
        if (device?.type !== 'bridge') return;

        const room = BridgeCommands.room(device.id);
        this.server.in(room).except(socket.id).disconnectSockets(true);
        socket.join(room);
        await this.contact(socket, device);
        this.announce(device);
        this.logger.log(`bridge ${device.id} connected (socket ${socket.id})`);
    }

    async handleDisconnect(socket: Socket) {
        const device = socket.data?.device as TAuthenticatedDevice | undefined;
        if (device?.type !== 'bridge') return;

        const key = `bridges:socket:${device.id}`;
        const contact = await this.redis.get<TBridgeSocket>(key);
        if (contact?.socket !== socket.id) return;

        await this.redis.set(key, {...contact, socket: null}, SOCKET_TTL);
        this.announce(device);
        this.logger.log(`bridge ${device.id} disconnected`);
    }

    /** The bridge says it is there on connecting and every 30 seconds. */
    @SubscribeMessage('health')
    async health(@ConnectedSocket() socket: Socket) {
        const device = socket.data?.device as TAuthenticatedDevice | undefined;
        if (device?.type !== 'bridge') return;

        const room = BridgeCommands.room(device.id);
        if (!socket.rooms.has(room)) {
            this.server.in(room).except(socket.id).disconnectSockets(true);
            socket.join(room);
        }
        await this.contact(socket, device);
    }

    /** Keeps which socket the bridge holds and when it was last heard. */
    private async contact(socket: Socket, device: TAuthenticatedDevice) {
        await this.redis.set(`bridges:socket:${device.id}`, {
            id: device.id,
            socket: socket.id,
            last_contact_time: new Date().toISOString(),
        } satisfies TBridgeSocket, SOCKET_TTL);
    }

    private announce(device: TAuthenticatedDevice) {
        this.userSocket.notifyReload({table: 'bridge.bridge', event: 'updated', ids: [device.id]});
    }
}

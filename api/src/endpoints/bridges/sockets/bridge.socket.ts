import {HttpStatus, Logger, UseGuards} from "@nestjs/common";
import {ConnectedSocket, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer} from "@nestjs/websockets";
import {DateTime} from "luxon";
import {Namespace, Socket} from "socket.io";
import {CacheManager} from "../../../services/cache/cache-manager.js";
import {InjectCache} from "../../../services/cache/other/cache-inject.js";
import {CacheDB} from "../../../services/cache/other/CacheDB.js";
import {ErrorCodes} from "../../../shared/enums/ErrorCodes.enum.js";
import {Exception} from "../../../shared/exceptions/exception.js";
import {formatToIso} from "../../../shared/utils/time.js";
import {Public} from "../../auth/decorators/public.decorator.js";
import {SocketAuthenticatedDevice} from "../../auth/decorators/SocketAuthenticatedDevice.decorator.js";
import {authenticateDevice} from "../../auth/device-auth.js";
import {DeviceGuard} from "../../auth/guards/device.guard.js";
import {TAuthenticatedDevice} from "../../auth/types/AuthenticatedDevice.type.js";
import {UsersSocket} from "../../users/sockets/users.socket.js";
import {BridgeCommands} from "./bridge-commands.service.js";

/** Which socket a bridge holds and when it was last heard on it: what "connected" in the portal is read from. */
export type TBridgeSocket = {
    id: string;
    socket: string | null;
    organization_id: string;
    last_contact_time: string;
};

const SOCKET_TTL = 60 * 60 * 24 * 15; // 15 days: kept for as long as possible

/**
 * The bridges' sockets. A bridge is checked once, as its socket connects (`authenticateDevice`, refused as
 * "unauthorized", which the bridge takes as a reason to wait before trying again), and joins its room then, dropping any
 * other socket it held: one socket per bridge, so a command never waits on a connection the bridge already left.
 */
@Public(true)
@WebSocketGateway({
    transports: ["websocket", "polling"],
    cors: {
        origin: "*",
        methods: ["GET", "POST"],
        transports: ["websocket", "polling"],
    },
    namespace: "/bridges",
    allowUpgrades: true,
    allowEIO3: true
})
export class BridgesSocket implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
    private readonly logger = new Logger(BridgesSocket.name);

    @WebSocketServer()
    server!: Namespace

    constructor(
        @InjectCache(CacheDB.HEALTH) private healthCM: CacheManager,
        @InjectCache(CacheDB.AUTH) private authCM: CacheManager,
        private readonly userSocket: UsersSocket,
        private readonly commands: BridgeCommands,
    ) {
    }

    afterInit(server: Namespace) {
        this.commands.attach(server);

        server.use((socket, next) => {
            authenticateDevice(socket.handshake?.headers as Record<string, unknown>, this.authCM)
                .then(device => {
                    if (device.type !== 'bridge') return next(new Error('unauthorized'));
                    socket.data ??= {};
                    socket.data.device = {...device, checked_at: Date.now()} satisfies TAuthenticatedDevice;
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
        await this.server.in(room).except(socket.id).disconnectSockets(true);
        socket.join(room);
        await this.contact(socket, device);
        await this.announce(device);
    }

    async handleDisconnect(socket: Socket) {
        const device = socket.data?.device as TAuthenticatedDevice | undefined;
        if (device?.type !== 'bridge') return;

        const key = `bridges:socket:${device.id}`;
        const contact = await this.healthCM.get<TBridgeSocket>(key);
        if (contact?.socket !== socket.id) return;

        await this.healthCM.set(key, {...contact, socket: null}, {ttl: SOCKET_TTL});
        await this.announce(device);
    }

    /** The bridge says it is there on connecting and every 30 seconds. */
    @UseGuards(DeviceGuard)
    @SubscribeMessage("health")
    private async health(
        @ConnectedSocket() socket: Socket,
        @SocketAuthenticatedDevice() device: TAuthenticatedDevice
    ) {
        this.assertBridge(device);

        // A socket from before the checks at connecting (another pod, mid-deploy) joins its room here.
        const room = BridgeCommands.room(device.id);
        const joining = !socket.rooms.has(room);
        if (joining) {
            await this.server.in(room).except(socket.id).disconnectSockets(true);
            socket.join(room);
        }

        await this.contact(socket, device);
        if (joining) await this.announce(device);
    }

    private assertBridge(device: TAuthenticatedDevice) {
        if (device.type !== 'bridge') {
            throw new Exception("invalid device for this socket", HttpStatus.UNAUTHORIZED, ErrorCodes.GENERAL.NOT_HANDLED);
        }
    }

    /** Keeps which socket the bridge holds and when it was last heard. */
    private async contact(socket: Socket, device: TAuthenticatedDevice) {
        await this.healthCM.set(`bridges:socket:${device.id}`, {
            id: device.id,
            socket: socket.id,
            organization_id: device.organization_id,
            last_contact_time: formatToIso(DateTime.now()),
        } satisfies TBridgeSocket, {ttl: SOCKET_TTL});
    }

    private async announce(device: TAuthenticatedDevice) {
        await this.userSocket.notifyReload({
            table: 'bridge.bridge',
            event: 'updated',
            target: 'organization',
            ids: [device.id],
        }, device.organization_id).catch(e => this.logger.error(`could not announce bridge ${device.id}`, (e as Error)?.stack));
    }
}

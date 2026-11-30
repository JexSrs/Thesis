import {UseGuards} from "@nestjs/common";
import {ConnectedSocket, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer} from "@nestjs/websockets";
import {Server, Socket} from "socket.io";
import {TTables} from "../../../database/table-config.js";
import {CacheManager} from "../../../services/cache/cache-manager.js";
import {InjectCache} from "../../../services/cache/other/cache-inject.js";
import {CacheDB} from "../../../services/cache/other/CacheDB.js";
import {SocketAction, SocketTarget} from "../../../services/sockets/decorators/notify-socket.decorator.js";
import {Public} from "../../auth/decorators/public.decorator.js";
import {SocketAuthenticatedUser} from "../../auth/decorators/SocketAuthenticatedUser.decorator.js";
import {UserGuard} from "../../auth/guards/user.guard.js";
import {TAuthenticatedUser} from "../../auth/types/AuthenticatedUser.type.js";
import {environment} from "../../../environment.js";

/**
 * The portal's socket (`/users`). Bridges reach the members' browsers through it:
 * - `data_reload` (`notifyReload`): a list or panel showing these rows reads them again (a bridge claimed, its
 *   heartbeat changed its version, its socket came or went, its certificate was issued);
 * - `bridge_claimed` (`emit`, to the member who opened the pairing code): the code was used;
 * - `bridge_sync` (`emit`, to the organization): a sync's progress, `started`, `progress` and `complete` with a percent.
 */
export type TResourceTypeChange = {
    table: TTables;
    // `reloaded`, with no ids: rows came in without an event each (a deploy), so the table's lists are read again whole
    event: SocketAction | 'reloaded';
    target: SocketTarget,
    ids: string[];
    user_id?: string;
    organization_id?: string;
}

@Public(true)
@WebSocketGateway({
    transports: ["websocket", "polling"],
    cors: {
        origin: [environment.FRONT_URL, environment.FRONT_URL_MINI].filter(Boolean),
        methods: ["GET", "POST"],
        transports: ["websocket", "polling"],
    },
    namespace: "/users",
    allowUpgrades: true,
    allowEIO3: true
})
export class UsersSocket implements OnGatewayConnection, OnGatewayDisconnect {
    private readonly SOCKET_EXP = 3600;

    @WebSocketServer()
    server!: Server

    constructor(
        @InjectCache(CacheDB.HEALTH) private healthCM: CacheManager,
    ) {
    }

    async handleConnection(socket: Socket) {
        console.log('[User Gateway] Socket id', socket.id, 'connected');
    }

    async handleDisconnect(socket: Socket) {
        console.log('[User Gateway] Socket id', socket.id, 'disconnected');
        await this.removeSocket(socket.id);
    }

    @UseGuards(UserGuard)
    @SubscribeMessage("health")
    async health(
        @ConnectedSocket() socket: Socket,
        @SocketAuthenticatedUser() user: TAuthenticatedUser
    ) {
        socket.join(`organizations:${user.organizationId}`);

        // Assign socket to user using redis
        const orgKey = `organizations:${user.organizationId}:users:${user.id}`;
        const userKey = `users:${user.id}`;
        await this.healthCM.sadd(orgKey, [socket.id]);
        await this.healthCM.expire(orgKey, this.SOCKET_EXP);

        await this.healthCM.sadd(userKey, [socket.id]);
        await this.healthCM.expire(userKey, this.SOCKET_EXP);

        // Store reverse mapping, to handle disconnection
        await this.healthCM.set(`sockets:${socket.id}:organization`, orgKey, {ttl: this.SOCKET_EXP});
        await this.healthCM.set(`sockets:${socket.id}:user`, userKey, {ttl: this.SOCKET_EXP});
    }

    async notifyReload(data: TResourceTypeChange | TResourceTypeChange[], organizationId?: string, userId?: string) {
        if(!Array.isArray(data)) {
            data = [data];
        }

        const socketIds = await this.getSocketIds(organizationId, userId);
        if(!socketIds.length) return;

        this.server.to(socketIds).emit("data_reload", data);
    }

    async emit(event: string, data: any, organizationId?: string, userId?: string) {
        const socketIds = await this.getSocketIds(organizationId, userId);
        if(!socketIds.length) return;

        this.server.to(socketIds).emit(event, data);
    }

    // … (disconnecting the sockets of a deactivated organization or user, and looking up one member's sockets, omitted)

    private async getSocketIds(organizationId?: string, userId?: string) {
        if (organizationId && !userId) {
            // Return Organization room ID
            return [`organizations:${organizationId}`];
        } else if (!organizationId && userId) {
            return await this.healthCM.smembers<string>(`users:${userId}`);
        } else if (organizationId && userId) {
            return await this.healthCM.smembers<string>(`organizations:${organizationId}:users:${userId}`);
        } else {
            // Target everyone
            return [];
        }
    }

    private async removeSocket(socketId: string): Promise<void> {
        const orgKey = await this.healthCM.get<string>(`sockets:${socketId}:organization`);
        if(orgKey) {
            await this.healthCM.srem(orgKey, [socketId]);
            await this.healthCM.del(`sockets:${socketId}:organization`);
        }

        const userKey = await this.healthCM.get<string>(`sockets:${socketId}:user`);
        if(userKey) {
            await this.healthCM.srem(userKey, [socketId]);
            await this.healthCM.del(`sockets:${socketId}:user`);
        }
    }
}

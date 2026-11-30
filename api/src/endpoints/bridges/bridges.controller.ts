import {Body, Controller, Delete, Get, Param, Patch, Post, Query, Headers} from '@nestjs/common';
import {AuthzService} from "../../services/authz/authz.service.js";
import {NotifySocket} from "../../services/sockets/decorators/notify-socket.decorator.js";
import {ActionRequest, CreateRequest, DeleteRequest, GetRequest, PaginationRequest, StatisticRequest, UpdateRequest} from "../../shared/decorators/method.decorator.js";
import {Permissions} from "../../shared/enums/permissions.enum.js";
import {ParseArrayPipe} from "../../shared/pipes/ParseArray.pipe.js";
import {AuditLog} from '../audit-logs/decorators/audit.decorator.js';
import {AuthenticatedUser} from "../auth/decorators/AuthenticatedUser.decorator.js";
import {Perk} from "../auth/decorators/perk.decorator.js";
import {ReqPerms} from "../auth/decorators/permissions.decorator.js";
import {GlobalQuota} from "../auth/decorators/quota.decorator.js";
import {TAuthenticatedUser} from "../auth/types/AuthenticatedUser.type.js";
import {BridgesService} from './bridges.service.js';
import {CreateBridgeDto} from "./dto/create-bridge.dto.js";
import {SearchBridgesDto} from './dto/search-bridges.dto.js';
import {StatisticsBridgesDto} from './dto/statistics-bridges.dto.js';
import {UpdateBridgeDto} from "./dto/update-bridge.dto.js";
import {Public} from '../auth/decorators/public.decorator.js';
import {ClaimDto} from './dto/claim.dto.js';
import {HeartbeatDto} from './dto/heartbeat.dto.js';
import {SyncDto} from './dto/sync.dto.js';
import {Throttle} from "../../services/throttler/decorator/throttle.decorator.js";

@Controller('bridges')
@Perk('bridges')
@AuditLog()
export class BridgesController {
    constructor(
        private readonly bridgesService: BridgesService,
        private readonly authzService: AuthzService,
    ) {
    }

    @Get()
    @ReqPerms(Permissions.BRIDGE_GET)
    @PaginationRequest('bridge.bridge')
    async paginate(
        @Query() params: SearchBridgesDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return this.bridgesService.paginate(params, user);
    }

    @Get('/statistics')
    @ReqPerms(Permissions.BRIDGE_STATISTICS)
    @StatisticRequest('bridge.bridge')
    async statistics(
        @Query() params: StatisticsBridgesDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        const countFiles = await this.authzService.hasPermissions(user, Permissions.FILES_GET.id, false);
        return this.bridgesService.statistics(params, user, countFiles);
    }

    @Get('/:id')
    @ReqPerms(Permissions.BRIDGE_GET)
    @GetRequest('bridge.bridge')
    async get(
        @Param("id", new ParseArrayPipe()) ids: string[],
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return this.bridgesService.get(ids, user);
    }

    @Post()
    @ReqPerms(Permissions.BRIDGE_CREATE)
    @CreateRequest('bridge.bridge')
    @GlobalQuota('bridges')
    @NotifySocket({
        table: 'bridge.bridge',
        event: 'created',
        target: 'organization',
        ids: (request, response) => response.body.id
    })
    async create(
        @Body() body: CreateBridgeDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return await this.bridgesService.create(body, user);
    }

    @Post('/claim')
    @Public(true)
    @Throttle({
        window: 60_000,
        requests: 10
    })
    async claim(
        @Body() body: ClaimDto,
    ) {
        return await this.bridgesService.claim(body);
    }

    @Post('/heartbeat')
    @Public(true)
    async heartbeat(
        @Body() body: HeartbeatDto,
        @Headers('x-client-id') clientId: string,
        @Headers('x-client-secret') clientSecret: string,
    ) {
        return await this.bridgesService.heartbeat(body, clientId, clientSecret);
    }

    @Post('/sync')
    @Public(true)
    async sync(
        @Body() body: SyncDto,
        @Headers('x-client-id') clientId: string,
        @Headers('x-client-secret') clientSecret: string,
    ) {
        return await this.bridgesService.sync(body, clientId, clientSecret);
    }

    @Patch('/:id')
    @ReqPerms(Permissions.BRIDGE_UPDATE)
    @UpdateRequest('bridge.bridge')
    @NotifySocket({
        table: 'bridge.bridge',
        event: 'updated',
        target: 'organization',
        ids: (request) => request.params.id,
    }, {
        table: 'file.file',
        event: 'updated',
        target: 'organization',
        ids: (request, response) => response.body.moved?.length ? response.body.moved : null,
    })
    async update(
        @Param("id") id: string,
        @Body() body: UpdateBridgeDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return await this.bridgesService.update(id, body, user);
    }

    @Post('/:id/certificate')
    @ReqPerms(Permissions.BRIDGE_UPDATE)
    @ActionRequest('bridge.bridge', 'certificate.issue')
    @Throttle({
        window: 60_000,
        requests: 5
    })
    @NotifySocket({
        table: 'bridge.bridge',
        event: 'updated',
        target: 'organization',
        ids: (request) => request.params.id,
    })
    async certificate(
        @Param("id") id: string,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        await this.authzService.hasAccess(user, 'bridge.bridge', [id], 'UPDATE');
        return await this.bridgesService.certificate(id, user);
    }

    @Delete('/:id')
    @ReqPerms(Permissions.BRIDGE_DELETE)
    @DeleteRequest('bridge.bridge')
    @NotifySocket({
        table: 'bridge.bridge',
        event: 'deleted',
        target: 'organization',
        ids: (request) => request.params.id,
    })
    async delete(
        @Param('id', new ParseArrayPipe()) ids: string[],
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return await this.bridgesService.delete(ids, user);
    }
}

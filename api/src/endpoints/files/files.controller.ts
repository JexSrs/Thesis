import {Body, Controller, Delete, Get, Param, Patch, Query} from '@nestjs/common';
import {TraceReqBody} from "../../services/audit/decorators/decorators.js";
import {RequestTrace} from "../../services/audit/other/request-trace.service.js";
import {AuthzService} from "../../services/authz/authz.service.js";
import {NotifySocket} from "../../services/sockets/decorators/notify-socket.decorator.js";
import {DeleteRequest, GetRequest, PaginationRequest, UpdateRequest} from "../../shared/decorators/method.decorator.js";
import {Permissions} from "../../shared/enums/permissions.enum.js";
import {ParseArrayPipe} from "../../shared/pipes/ParseArray.pipe.js";
import {AuditLog} from "../audit-logs/decorators/audit.decorator.js";
import {AuthenticatedUser} from '../auth/decorators/AuthenticatedUser.decorator.js';
import {Perk} from "../auth/decorators/perk.decorator.js";
import {ReqPerms} from "../auth/decorators/permissions.decorator.js";
import {TAuthenticatedUser} from '../auth/types/AuthenticatedUser.type.js';
import {SearchFilesDto} from './dto/search-files.dto.js';
import {UpdateFileDto} from "./dto/update-file.dto.js";
import {UpdateFolderDto} from "./dto/update-folder.dto.js";
import {DeleteFolderDto} from "./dto/delete-folder.dto.js";
import {FilesService} from './files.service.js';
import {withUserIds} from "../../shared/utils/database.js";

@Controller('files')
@Perk('files')
@AuditLog()
export class FilesController {
    constructor(
        private readonly filesService: FilesService,
        private readonly authzService: AuthzService,
        private trace: RequestTrace,
    ) {
    }

    @Get()
    @ReqPerms(Permissions.FILES_GET)
    @PaginationRequest('file.file')
    async paginate(
        @Query() params: SearchFilesDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        if (params.resource_id) {
            await this.authzService.hasAccess(user, params.resource_type!, params.resource_id, 'READ');
            this.trace.resource(params.resource_type!, params.resource_id);
        }

        if (params.bridge_id) {
            await this.authzService.hasBridgeAccess(user, params.bridge_id, 'READ');
            this.trace.resource('bridge.bridge', params.bridge_id);
        }

        return this.filesService.paginate(params, user);
    }

    // … (statistics, storage buckets, moves between storages, linked records and downloads of uploaded files omitted)

    @Get('/:id')
    @ReqPerms(Permissions.FILES_GET)
    @GetRequest('file.file')
    async get(
        @Param('id', new ParseArrayPipe()) ids: string[],
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return this.filesService.get(ids, user);
    }

    // … (`POST /files/sign` and `POST /files/upload` omitted. Before anything is stored, both call
    // `filesService.assertOutsideBridges(path, user)`: nothing is uploaded into a bridge's folder (`file.bridge-folder`).)

    @Patch('/folders')
    @ReqPerms(Permissions.FILES_UPDATE)
    @TraceReqBody()
    @UpdateRequest('file.file', true)
    @NotifySocket({
        table: 'file.file',
        event: 'updated',
        target: 'organization',
        ids: (request, response) => response.body.updated,
    }, {
        table: 'bridge.bridge',
        event: 'updated',
        target: 'organization',
        ids: (request, response) => response.body.bridges?.length ? response.body.bridges : null,
    })
    async updateFolder(
        @Body() body: UpdateFolderDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        const result = await this.filesService.updateFolder(body, user);
        this.trace.resource('file.file', result.updated);
        return result;
    }

    @Delete('/folders')
    @ReqPerms(Permissions.FILES_DELETE)
    @DeleteRequest('file.file')
    @NotifySocket({
        table: 'file.file',
        event: 'deleted',
        target: 'organization',
        ids: (request, response) => response.body.deleted,
    }, {
        table: 'file.file',
        event: 'updated',
        target: 'organization',
        ids: (request, response) => response.body.updated,
    })
    async deleteFolder(
        @Query() params: DeleteFolderDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        if (!params.delete_files) {
            await this.authzService.hasPermissions(user, Permissions.FILES_UPDATE.id);
        }

        const result = await this.filesService.deleteFolder(params, user);
        this.trace.resource('file.file', [...result.deleted, ...result.updated]);
        return result;
    }

    @Patch(':id')
    @ReqPerms(Permissions.FILES_UPDATE)
    @TraceReqBody()
    @UpdateRequest('file.file')
    @NotifySocket({
        table: 'file.file',
        event: 'updated',
        target: 'organization',
        ids: (request) => request.params.id,
    })
    async update(
        @Param('id') id: string,
        @Body() body: UpdateFileDto,
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        const links = [...(body.add_resources ?? []), ...(body.remove_resources ?? [])];
        for (const r of links) {
            await this.authzService.hasAccess(user, r.resource_type, r.resource_id, 'UPDATE');
            this.trace.resource(r.resource_type, r.resource_id);
        }

        return withUserIds(await this.filesService.update(id, body, user));
    }

    @Delete('/:id')
    @ReqPerms(Permissions.FILES_DELETE)
    @DeleteRequest('file.file')
    @NotifySocket({
        table: 'file.file',
        event: 'deleted',
        target: 'organization',
        ids: (request, response) => response.body.deleted,
    })
    async delete(
        @Param('id', new ParseArrayPipe()) ids: string[],
        @AuthenticatedUser() user: TAuthenticatedUser,
    ) {
        return this.filesService.delete(ids, user);
    }
}

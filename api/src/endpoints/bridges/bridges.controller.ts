import {applyDecorators, Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, UseGuards} from '@nestjs/common';
import {ApiBearerAuth, ApiHeader, ApiOperation, ApiTags} from '@nestjs/swagger';
import {Throttle, ThrottlerGuard} from '@nestjs/throttler';
import {Public} from '../../shared/auth/public.decorator';
import {BridgesService} from './bridges.service';
import {ClaimDto} from './dto/claim.dto';
import {HeartbeatDto} from './dto/heartbeat.dto';
import {SyncDto} from './dto/sync.dto';
import {UpdateBridgeDto} from './dto/update-bridge.dto';

/** The bridge's own routes: it proves itself with the credentials its claim gave it. */
const BridgeCredentials = () => applyDecorators(
    ApiHeader({name: 'X-Client-Id', required: true, description: 'The bridge\'s client_id from its claim.'}),
    ApiHeader({name: 'X-Client-Secret', required: true, description: 'The bridge\'s client_secret from its claim.'}),
);

@ApiTags('bridges')
@Controller('bridges')
export class BridgesController {
    constructor(
        private readonly bridgesService: BridgesService,
    ) {
    }

    @Get()
    @ApiBearerAuth('admin')
    @ApiOperation({summary: 'The bridges, each with its status from its last heartbeat.'})
    async list() {
        return this.bridgesService.list();
    }

    @Post()
    @ApiBearerAuth('admin')
    @ApiOperation({summary: 'A pairing code for a new bridge: 8 characters, valid for 15 minutes, usable once.'})
    async create() {
        return this.bridgesService.create();
    }

    @Post('/claim')
    @Public()
    @UseGuards(ThrottlerGuard)
    @Throttle({default: {ttl: 60_000, limit: 10}})
    @ApiOperation({summary: 'Called by the bridge: trades a pairing code for its credentials. 10 requests per minute.'})
    async claim(@Body() body: ClaimDto) {
        return this.bridgesService.claim(body);
    }

    @Post('/heartbeat')
    @Public()
    @HttpCode(200)
    @BridgeCredentials()
    @ApiOperation({summary: 'Called by the bridge every 30 seconds: how it stands. Answers origins, signing key and certificate as needed.'})
    async heartbeat(
        @Body() body: HeartbeatDto,
        @Headers('x-client-id') clientId: string,
        @Headers('x-client-secret') clientSecret: string,
    ) {
        return this.bridgesService.heartbeat(body, clientId, clientSecret);
    }

    @Post('/sync')
    @Public()
    @HttpCode(200)
    @BridgeCredentials()
    @ApiOperation({summary: 'Called by the bridge after a scan found changes: a full or incremental list of its files.'})
    async sync(
        @Body() body: SyncDto,
        @Headers('x-client-id') clientId: string,
        @Headers('x-client-secret') clientSecret: string,
    ) {
        return this.bridgesService.sync(body, clientId, clientSecret);
    }

    @Get('/:id')
    @ApiBearerAuth('admin')
    @ApiOperation({summary: 'One bridge, with its status from its last heartbeat.'})
    async get(@Param('id', ParseUUIDPipe) id: string) {
        return this.bridgesService.get(id);
    }

    @Patch('/:id')
    @ApiBearerAuth('admin')
    @ApiOperation({summary: 'Renames a bridge; its folder in Files follows the name.'})
    async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateBridgeDto) {
        return this.bridgesService.update(id, body);
    }

    @Post('/:id/certificate')
    @ApiBearerAuth('admin')
    @HttpCode(200)
    @ApiOperation({summary: 'Starts issuing the bridge\'s TLS certificate again now (only with BRIDGE_TLS_ENABLED).'})
    async certificate(@Param('id', ParseUUIDPipe) id: string) {
        return this.bridgesService.certificate(id);
    }

    @Delete('/:id')
    @ApiBearerAuth('admin')
    @ApiOperation({summary: 'Deletes a bridge and its files\' rows. Nothing changes on its computer.'})
    async delete(@Param('id', ParseUUIDPipe) id: string) {
        return this.bridgesService.delete(id);
    }
}

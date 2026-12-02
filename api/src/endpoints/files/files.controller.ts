import {Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Query} from '@nestjs/common';
import {ApiBearerAuth, ApiOperation, ApiTags} from '@nestjs/swagger';
import {DeleteFolderDto} from './dto/delete-folder.dto';
import {SearchFilesDto} from './dto/search-files.dto';
import {UpdateFileDto} from './dto/update-file.dto';
import {UpdateFolderDto} from './dto/update-folder.dto';
import {FilesService} from './files.service';

@ApiTags('files')
@ApiBearerAuth('admin')
@Controller('files')
export class FilesController {
    constructor(
        private readonly filesService: FilesService,
    ) {
    }

    @Get()
    @ApiOperation({summary: 'Browses a folder (path), or searches file names (search); each file with signed links to it on its bridge.'})
    async paginate(@Query() params: SearchFilesDto) {
        return this.filesService.paginate(params);
    }

    @Patch('/folders')
    @ApiOperation({summary: 'Renames or moves a folder inside a synced folder; the bridge does it on its computer first.'})
    async updateFolder(@Body() body: UpdateFolderDto) {
        return this.filesService.updateFolder(body);
    }

    @Delete('/folders')
    @ApiOperation({summary: 'Deletes a folder inside a synced folder with its files, or moves its files to destination.'})
    async deleteFolder(@Query() params: DeleteFolderDto) {
        return this.filesService.deleteFolder(params);
    }

    @Get('/:id')
    @ApiOperation({summary: 'A file, with links to it on its bridge signed for an hour (url, and download_url).'})
    async get(@Param('id', ParseUUIDPipe) id: string) {
        return this.filesService.get(id);
    }

    @Patch('/:id')
    @ApiOperation({summary: 'Renames a file or moves it within its synced folder; the bridge does it on its computer first.'})
    async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateFileDto) {
        return this.filesService.update(id, body);
    }

    @Delete('/:id')
    @ApiOperation({summary: 'Deletes a file on its bridge\'s computer; the row goes once the bridge confirms.'})
    async delete(@Param('id', ParseUUIDPipe) id: string) {
        return this.filesService.delete(id);
    }
}

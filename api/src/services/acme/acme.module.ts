import {Module} from '@nestjs/common';
import {AcmeService} from './acme.service.js';
import {OpendnsService} from './opendns.service.js';

@Module({
    providers: [AcmeService, OpendnsService],
    exports: [AcmeService],
})
export class AcmeModule {}

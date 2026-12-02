import {Module} from '@nestjs/common';
import {AcmeService} from './acme.service';
import {OpendnsService} from './opendns.service';

@Module({
    providers: [AcmeService, OpendnsService],
    exports: [AcmeService],
})
export class AcmeModule {
}

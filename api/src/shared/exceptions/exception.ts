import {HttpException, HttpStatus} from '@nestjs/common';

/** An error the API answers with: `{statusCode, code, message}`. */
export class Exception extends HttpException {
    constructor(message: string, status: HttpStatus, public readonly code: string) {
        super({statusCode: status, code, message}, status);
    }
}

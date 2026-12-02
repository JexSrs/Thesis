import {ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger} from '@nestjs/common';
import {ThrottlerException} from '@nestjs/throttler';
import {Response} from 'express';
import {ZodValidationException} from 'nestjs-zod';
import {ErrorCodes} from '../enums/ErrorCodes.enum';

/** Every HTTP error as `{statusCode, code, message}`; validation errors carry their `issues` too. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
    private readonly logger = new Logger(AllExceptionsFilter.name);

    catch(exception: unknown, host: ArgumentsHost) {
        if (host.getType() !== 'http') throw exception;
        const response = host.switchToHttp().getResponse<Response>();

        if (exception instanceof ZodValidationException) {
            const error = exception.getZodError() as {issues?: unknown[]};
            response.status(HttpStatus.BAD_REQUEST).json({
                statusCode: HttpStatus.BAD_REQUEST,
                code: ErrorCodes.GENERAL.VALIDATION,
                message: 'the request is not valid',
                issues: error?.issues ?? [],
            });
            return;
        }

        if (exception instanceof ThrottlerException) {
            response.status(HttpStatus.TOO_MANY_REQUESTS).json({
                statusCode: HttpStatus.TOO_MANY_REQUESTS,
                code: ErrorCodes.AUTH.THROTTLED,
                message: 'too many requests, try again in a minute',
            });
            return;
        }

        if (exception instanceof HttpException) {
            const status = exception.getStatus();
            const body = exception.getResponse();
            const object = typeof body === 'object' && body ? body as Record<string, unknown> : {message: body};
            response.status(status).json({
                statusCode: status,
                code: object.code ?? (status === HttpStatus.NOT_FOUND ? 'general.not-found' : ErrorCodes.GENERAL.NOT_HANDLED),
                message: object.message ?? exception.message,
            });
            return;
        }

        this.logger.error('unhandled error', (exception as Error)?.stack ?? String(exception));
        response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
            statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
            code: ErrorCodes.GENERAL.NOT_HANDLED,
            message: 'something went wrong',
        });
    }
}

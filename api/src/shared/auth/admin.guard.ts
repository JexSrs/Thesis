import {CanActivate, ExecutionContext, HttpStatus, Injectable} from '@nestjs/common';
import {Reflector} from '@nestjs/core';
import {Request} from 'express';
import {environment} from '../../environment';
import {ErrorCodes} from '../enums/ErrorCodes.enum';
import {Exception} from '../exceptions/exception';
import {bearer, isAdminToken} from './admin-token';
import {IS_PUBLIC} from './public.decorator';

/**
 * Guards every HTTP route but the `@Public()` ones with `Authorization: Bearer <ADMIN_TOKEN>`. This one token stands
 * in for the full CRM's users, roles, permissions and row-level access.
 */
@Injectable()
export class AdminGuard implements CanActivate {
    constructor(private readonly reflector: Reflector) {
    }

    canActivate(context: ExecutionContext) {
        if (context.getType() !== 'http') return true;
        if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;

        const request = context.switchToHttp().getRequest<Request>();
        if (isAdminToken(bearer(request.headers.authorization), environment.ADMIN_TOKEN)) return true;
        throw new Exception('a valid admin token is required', HttpStatus.UNAUTHORIZED, ErrorCodes.AUTH.FAILED);
    }
}

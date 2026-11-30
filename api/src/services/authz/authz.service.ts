import {HttpStatus, Injectable} from '@nestjs/common';
import {z} from "zod";
import {and, eq, inArray, isNull} from 'drizzle-orm';
import {drizzledb} from '../../database/index.js';
import {
    Bridge,
    File,
    // … (the other tables of the CRM omitted)
} from '../../database/schemas/index.js';
import {TTables} from "../../database/table-config.js";
import {TAuthenticatedUser} from '../../endpoints/auth/types/AuthenticatedUser.type.js';
import {ErrorCodes} from '../../shared/enums/ErrorCodes.enum.js';
import {Permissions} from '../../shared/enums/permissions.enum.js';
import {Exception} from '../../shared/exceptions/exception.js';
import {unique} from "../../shared/utils/arrays.js";
import {CacheManager} from '../cache/cache-manager.js';
import {InjectCache} from "../cache/other/cache-inject.js";
import {CacheDB} from "../cache/other/CacheDB.js";
import {ABACService} from "./abac.service.js";
import {Action} from "./types/permission-attribute.js";

/**
 * Excerpt: the checks for bridges and files. Each `has<Table>Access` reads the rows by id within the member's
 * organization, lets ABAC (`ABACService.inject`) filter them by the row's attributes, IAM grants and ownership, and then
 * asks for the permission (RBAC) that the action takes on that table.
 */
@Injectable()
export class AuthzService {
    constructor(
        @InjectCache(CacheDB.ENDPOINTS) private endpointsCM: CacheManager,
    ) {
    }

    async hasAccess(user: TAuthenticatedUser, type: TTables, id: string | null | undefined | string[], accessType: Action, throwError: boolean = true): Promise<boolean> {
        switch (type) {
            // … (the other tables of the CRM omitted)

            case 'bridge.bridge':
                return this.hasBridgeAccess(user, id, accessType, throwError);

            case 'file.file':
                return this.hasFilesAccess(user, id, accessType, throwError);
        }

        return this.reject(ErrorCodes.AUTH.INSUFFICIENT_PERMISSIONS, throwError);
    }

    // ===================================
    // Bridges
    // ===================================
    async hasBridgeAccess(authUser: TAuthenticatedUser, id: string | null | undefined | string[], accessType: Action, throwError: boolean = true): Promise<boolean> {
        if (id && this.isValidID(id)) {
            id = unique(id);
            const query = drizzledb
                .select({
                    id: Bridge.id,
                    owner_id: Bridge.owner_id,
                })
                .from(Bridge)
                .where(and(
                    inArray(Bridge.id, id),
                    eq(Bridge.organization_id, authUser.organizationId!),
                ))
                .$dynamic();

            if (accessType !== 'OWNER' && accessType !== 'SAME_ORGANIZATION') {
                ABACService.inject(authUser, Bridge, query, accessType);
            }

            const items = await query;

            if (items.length === id.length) {
                const userPerms = await this.getAllUserPerms(authUser);

                if ((accessType === 'READ' || accessType === 'SAME_ORGANIZATION' || accessType === 'USE') && userPerms.find(perm => perm === Permissions.BRIDGE_GET.id)) {
                    return true;
                } else if (accessType === 'UPDATE' && userPerms.find(perm => perm === Permissions.BRIDGE_UPDATE.id)) {
                    return true;
                } else if (accessType === 'DELETE' && userPerms.find(perm => perm === Permissions.BRIDGE_DELETE.id)) {
                    return true;
                } else if (accessType === 'OWNER' && this.isOwner(authUser, items)) {
                    return true;
                }
            }
        }

        return this.reject(ErrorCodes.BRIDGE.NOT_FOUND, throwError);
    }

    // ===================================
    // File
    // ===================================

    async hasFilesAccess(authUser: TAuthenticatedUser, id: string | null | undefined | string[], accessType: Action, throwError: boolean = true): Promise<boolean> {
        if (id && this.isValidID(id)) {
            id = unique(id);
            const query = drizzledb
                .select({
                    id: File.id,
                    owner_id: File.owner_id,
                })
                .from(File)
                .where(and(
                    inArray(File.id, id),
                    eq(File.organization_id, authUser.organizationId!),
                    // A file a record holds is reached through that record alone: no route of Files' opens, links or moves it.
                    isNull(File.holder_type),
                ))
                .$dynamic();

            // If requested owner option, skip all heavy joins and checks; owner_id will be checked below either way
            if (accessType !== 'OWNER' && accessType !== 'SAME_ORGANIZATION') {
                ABACService.inject(authUser, File, query, accessType);
            }

            const items = await query;

            // Check all the items exist and are in the same organization
            if (items.length === id.length) {
                const userPerms = await this.getAllUserPerms(authUser);

                if ((accessType === 'READ' || accessType === 'SAME_ORGANIZATION' || accessType === 'USE') && userPerms.find(perm => perm === Permissions.FILES_GET.id)) {
                    return true;
                } else if (accessType === 'UPDATE' && userPerms.find(perm => perm === Permissions.FILES_UPDATE.id)) {
                    return true;
                } else if (accessType === 'DELETE' && userPerms.find(perm => perm === Permissions.FILES_DELETE.id)) {
                    return true;
                } else if (accessType === 'OWNER' && this.isOwner(authUser, items)) {
                    return true;
                }
            }
        }

        return this.reject(ErrorCodes.FILE.NOT_FOUND, throwError);
    }

    async hasPermissions(authUser: TAuthenticatedUser, permissions: Permissions | Permissions[], throwError: boolean = true): Promise<boolean> {
        permissions = unique(permissions);

        const allUserPerms = await this.getAllUserPerms(authUser);
        const has = permissions.every((perm) => allUserPerms.includes(perm));
        if (!has && throwError) throw new Exception('does not have required permission', HttpStatus.FORBIDDEN, ErrorCodes.AUTH.INSUFFICIENT_PERMISSIONS);
        return has;
    }

    private readonly userPermsCache = new WeakMap<TAuthenticatedUser, Promise<Permissions[]>>();

    async getAllUserPerms(authUser: TAuthenticatedUser | null): Promise<Permissions[]> {
        if (!authUser) return this.computeAllUserPerms(authUser);

        const cached = this.userPermsCache.get(authUser);
        if (cached) return cached;

        const promise = this.computeAllUserPerms(authUser);
        this.userPermsCache.set(authUser, promise);
        return promise;
    }

    /**
     * A member's permissions: those of their roles and their permission sets, and the ones given to them alone; a set's
     * DENY entries take a permission away whatever gave it. Roles and sets are the organization's own.
     */
    private async computeAllUserPerms(authUser: TAuthenticatedUser | null): Promise<Permissions[]> {
        const allRoles = await this.getOrganizationRoles(authUser!.organizationId!);
        const allPermissionSets = await this.getOrganizationPermissionSets(authUser!.organizationId!);

        const userRoles = authUser?.attributes?.roles ?? [];
        const userPermissionSets = authUser?.attributes?.permission_sets ?? [];
        const userPermissions = authUser?.attributes?.permissions ?? [];

        const allowed = new Set<string>();
        const denied = new Set<string>();

        userRoles.forEach(roleId => {
            const role = allRoles!.find(it => it.id === roleId);
            role?.permissions.forEach(p => allowed.add(p.id));
        });

        userPermissionSets.forEach(psId => {
            const ps = allPermissionSets!.find(it => it.id === psId);
            ps?.permissions.forEach(p => {
                if (p.policy === 'DENY') {
                    denied.add(p.id);
                } else {
                    allowed.add(p.id);
                }
            });
        });

        userPermissions.forEach(pId => allowed.add(pId));

        return Array.from(allowed).filter(pId => !denied.has(pId)) as Permissions[];
    }

    public reject(code: string, throwError: boolean): false {
        if (throwError) throw new Exception('requested resource was not found or you do not have permission', HttpStatus.NOT_FOUND, code);
        return false;
    }

    private isOwner<T extends {owner_id: string | null}>(user: TAuthenticatedUser, items: T[]): boolean {
        return items.every(it => it.owner_id === user.profileId || it.owner_id === user.id);
    }

    private isValidID(id: string | null | undefined | string[]) {
        if (!id) return false;
        id = unique(id);
        return id.every(it => z.uuid().safeParse(it).success);
    }

    // … (reading the organization's roles and permission sets, cached in `endpointsCM`, omitted:
    // `getOrganizationRoles`, `getOrganizationPermissionSets`)
}

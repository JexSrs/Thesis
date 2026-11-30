import {and, eq} from 'drizzle-orm';
import {drizzledb} from '../../../database/index.js';
import {Bridge} from '../../../database/schemas/index.js';
import {ABACService} from "../../../services/authz/abac.service.js";
import {applyPagination, getCommonWhereConditions, getNextCursor, getUserJoins, replaceUserIds} from "../../../shared/utils/database.js";
import {TAuthenticatedUser} from "../../auth/types/AuthenticatedUser.type.js";
import {SearchBridgesDto} from "../dto/search-bridges.dto.js";

const SortByMapping = {
    name: Bridge.name,
    created_at: Bridge.created_at,
    updated_at: Bridge.updated_at,
};

export const paginateBridges = async (params: SearchBridgesDto, user: TAuthenticatedUser, ids?: string[]) => {
    const {owner_select, creator_select, editor_select, applyUserJoins} = getUserJoins(Bridge);

    const query = drizzledb
        .select({
            bridge: {
                id: Bridge.id,
                organization_id: Bridge.organization_id,
                name: Bridge.name,
                description: Bridge.description,
                custom_key: Bridge.custom_key,
                folder: Bridge.folder,
                synced_at: Bridge.synced_at,
                sync: Bridge.sync,
                version: Bridge.version,
                created_at: Bridge.created_at,
                updated_at: Bridge.updated_at,
                created_by_id: Bridge.created_by_id,
                updated_by_id: Bridge.updated_by_id,

                abac: Bridge.abac,
                owner_id: Bridge.owner_id,

                ui: Bridge.ui,
                metadata: Bridge.metadata,
            },
            owner: owner_select,
            created_by: creator_select,
            updated_by: editor_select,
        })
        .from(Bridge)
        .where(and(
            ...getCommonWhereConditions(Bridge, params, ids),
            eq(Bridge.organization_id, user.organizationId!),
        ))
        .$dynamic();

    applyUserJoins(query);

    applyPagination(query, params, SortByMapping[params.sort_by], Bridge.id);

    ABACService.inject(user, Bridge, query, 'READ');

    const items = (await query).map(it => ({
        ...it.bridge,
        abac: it.bridge.owner_id === user.profileId ? it.bridge.abac : undefined,
        owner: it.owner,
        created_by: it.created_by,
        updated_by: it.updated_by,
    }));

    replaceUserIds(items);

    return {
        items,
        current_cursor: params.cursor ?? null,
        next_cursor: getNextCursor(items, SortByMapping[params.sort_by], params),
    };
};

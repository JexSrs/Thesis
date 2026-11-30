import {aliasedTable, and, eq, isNull, sql, SQL} from "drizzle-orm";
import {getTableConfig, PgColumn, PgSelect, PgTableWithColumns} from "drizzle-orm/pg-core";
import {drizzledb} from "../../database/index.js";
import {DefaultResourceAttributes, IAM, IAMAccessLevel, TIAMAccessLevel} from "../../database/schemas/index.js";
import {TAuthenticatedUser} from "../../endpoints/auth/types/AuthenticatedUser.type.js";
import {appendJoin, appendWhere, changeSelect} from "../../shared/utils/database.js";
import {Action} from "./types/permission-attribute.js";
import {TTables} from "../../database/table-config.js";

/**
 * The IAM levels that decide an action, in `IAMAccessLevel`'s order; anything else takes DELETE. A grant at a level allows
 * every action up to it, and a deny at a level stops every action from it up: a deny at READ stops everything, one at USE
 * leaves reading.
 */
export function iamLevels(action: Action): {allow: TIAMAccessLevel[]; deny: TIAMAccessLevel[]} {
    const found = IAMAccessLevel.indexOf(action as TIAMAccessLevel);
    const level = found === -1 ? IAMAccessLevel.indexOf('DELETE') : found;
    return {allow: IAMAccessLevel.slice(level), deny: IAMAccessLevel.slice(0, level + 1)};
}

export class ABACService {
    public static async getDefaultResourceAttributes<TTable extends PgTableWithColumns<any> & {id: PgColumn, abac: unknown}>(table: TTable, organizationId: string | undefined) {
        // `_` is a type-only declaration on drizzle's Table, so reading `table._.schema` throws at
        // runtime; getTableConfig is the supported way to reach it.
        const config = getTableConfig(table);
        const name = `${config.schema}.${config.name}` as TTables

        const [defaultAttrs] = await drizzledb
            .select({
                attributes: DefaultResourceAttributes.attributes,
            })
            .from(DefaultResourceAttributes)
            .where(and(
                organizationId ? eq(DefaultResourceAttributes.organization_id, organizationId) : isNull(DefaultResourceAttributes.organization_id),
                eq(DefaultResourceAttributes.resource_type, name)
            ))
            .limit(1);

        return defaultAttrs?.attributes || [];
    }

    public static inject<
        T extends PgSelect<any>,
        TTable extends {id: PgColumn, abac: unknown}
    >(
        user: TAuthenticatedUser,
        table: TTable,
        qb: T,
        action: Action,
        iamAlias?: string,
    ): T {
        // Nothing to match on without a profile: IAM rows and record attributes both hang off one,
        // and a caller who has none is outside any organization. Injecting anyway interpolated an
        // empty id into the raw SQL — `profile_id = ` — and the whole query failed to parse.
        if (!user.profileId) return qb;

        qb = this.joinIAM(user, table, qb, iamAlias);
        qb = appendWhere(qb, this.condition(user, table, action, iamAlias));

        return qb;
    }

    /** Joins the member's IAM row on `table`, which `condition` with the same alias reads. Needs a profile. */
    public static joinIAM<T extends PgSelect<any>>(user: TAuthenticatedUser, table: {id: PgColumn}, qb: T, iamAlias?: string): T {
        const iamTable = this.iamTable(iamAlias);
        return appendJoin(qb, 'left', iamTable, and(eq(sql`${iamTable.resource_id}::varchar`, sql`${table.id}::varchar`), eq(iamTable.profile_id, user.profileId!))!);
    }

    /**
     * Whether the member may do `action` on the row of `table`, for a query that went through `joinIAM` with the same alias.
     * `inject` appends it as it is; a caller that needs it inside an `OR` (a parent that may be missing) takes it from here.
     * Needs a profile.
     */
    public static condition(user: TAuthenticatedUser, table: any, action: Action, iamAlias?: string): SQL<unknown> {
        return this.getPermissionCondition(user, table, action, this.iamTable(iamAlias));
    }

    private static iamTable(iamAlias?: string): typeof IAM {
        return iamAlias ? aliasedTable(IAM, iamAlias) : IAM;
    }

    public static async paginate<
        T extends PgSelect<any>,
        TTable extends {id: PgColumn, abac: unknown}
    >(
        user: TAuthenticatedUser,
        table: TTable,
        qb: () => T,
        action: Action,
        publicSelectColumns: Record<string, unknown>,
    ) {
        const publicQuery = changeSelect(qb(), publicSelectColumns);
        const privateQuery = this.inject(user, table, qb(), action);

        const publicItems: any[] = await publicQuery;
        const privateItems: any[] = await privateQuery;

        for (let i = 0; i < publicItems.length; i++) {
            const publicId = publicItems[i].id;
            const privateItem = privateItems.find(it => it.id === publicId);

            if (privateItem) {
                publicItems[i] = privateItem;
                publicItems[i].needs_permission = false;
            } else {
                publicItems[i].needs_permission = true;
            }
        }

        return publicItems;
    }

    /**
     * Generates SQL condition for permission attribute checking
     * This can be used in any query to filter by permission attributes
     */
    private static getPermissionCondition(user: TAuthenticatedUser, table: any, action: Action, iamTable: typeof IAM): SQL<unknown> {
        const attributes = user.attributes;

        const attrCondition = attributes.attributes?.length
            ? sql.join(attributes.attributes.map(id => sql`(item->'attributes')::text LIKE ${'%' + id + '%'}`), sql` OR `)
            : sql`FALSE`;

        const deptCondition = attributes.departments?.length
            ? sql.join(attributes.departments.map(id => sql`(item->'departments')::text LIKE ${'%' + id + '%'}`), sql` OR `)
            : sql`FALSE`;

        const geoCondition = attributes.geographies?.length
            ? sql.join(attributes.geographies.map(id => sql`(item->'geographies')::text LIKE ${'%' + id + '%'}`), sql` OR `)
            : sql`FALSE`;

        const rolesCondition = attributes.roles?.length
            ? sql.join(attributes.roles.map(id => sql`(item->'roles')::text LIKE ${'%' + id + '%'}`), sql` OR `)
            : sql`FALSE`;

        // Entries are stored as inclusive "<start>-<end>" ranges; a missing end (legacy single-IP entries) collapses to the start.
        const ipv4Condition = user.ip_address
            ? sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(item->'ipv4_addresses') AS _ip(addr) WHERE ${user.ip_address}::inet >= split_part(_ip.addr, '-', 1)::inet AND ${user.ip_address}::inet <= COALESCE(NULLIF(split_part(_ip.addr, '-', 2), ''), split_part(_ip.addr, '-', 1))::inet)`
            : sql`FALSE`;

        const ipv6Condition = user.ip_address
            ? sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(item->'ipv6_addresses') AS _ip(addr) WHERE ${user.ip_address}::inet >= split_part(_ip.addr, '-', 1)::inet AND ${user.ip_address}::inet <= COALESCE(NULLIF(split_part(_ip.addr, '-', 2), ''), split_part(_ip.addr, '-', 1))::inet)`
            : sql`FALSE`;

        const levels = iamLevels(action);
        const allowLevels = levels.allow.map(it => `'${it}'`).join(',');
        const denyLevels = levels.deny.map(it => `'${it}'`).join(',');

        const localizedTime = sql`(now() AT TIME ZONE COALESCE(item->>'tzid', 'UTC'))`;

        return sql`
            (
                -- Check for DENY policy
                 NOT EXISTS (
                    SELECT 1 FROM ${IAM}
                    WHERE ${IAM.profile_id} = ${user.profileId!}
                        AND ${IAM.resource_id}::varchar = ${table.id}::varchar
                        AND ${IAM.granted} = TRUE
                        AND ${IAM.policy} = 'DENY'
                        AND ${IAM.access_level} IN (${sql.raw(denyLevels)})
                    LIMIT 1
                )
                AND
                (
                    -- Check for ALLOW policy
                    (${iamTable.profile_id} = ${user.profileId!} AND ${iamTable.access_level} IN (${sql.raw(allowLevels)}) AND ${iamTable.granted} = TRUE AND ${iamTable.policy} = 'ALLOW')
                    OR
                    -- Check for ownership
                    (${table.owner_id} = ${user.profileId!})
                    -- Check ABAC attributes
                    OR
                    (
                        ${table.abac} = '[]'::jsonb
                        OR
                        -- Check each item in the array
                        EXISTS (
                            SELECT 1
                            FROM jsonb_array_elements(${table.abac}) AS item
                            WHERE (
                                (jsonb_typeof(item->'attributes') IS NULL OR (item->'attributes')::text = '[]' OR (${attrCondition}))
                                AND
                                (jsonb_typeof(item->'departments') IS NULL OR (item->'departments')::text = '[]' OR (${deptCondition}))
                                AND
                                (jsonb_typeof(item->'geographies') IS NULL OR (item->'geographies')::text = '[]' OR (${geoCondition}))
                                AND
                                (jsonb_typeof(item->'roles') IS NULL OR (item->'roles')::text = '[]' OR (${rolesCondition}))
                                AND
                                (jsonb_typeof(item->'ipv4_addresses') IS NULL OR (item->'ipv4_addresses')::text = '[]' OR (${ipv4Condition}))
                                AND
                                (jsonb_typeof(item->'ipv6_addresses') IS NULL OR (item->'ipv6_addresses')::text = '[]' OR (${ipv6Condition}))
                                AND
                                (
                                    jsonb_typeof(item->'hours') IS NULL 
                                    OR (
                                        (item->'hours'->>0)::int <= EXTRACT(HOUR FROM ${localizedTime}) 
                                        AND (item->'hours'->>1)::int >= EXTRACT(HOUR FROM ${localizedTime})
                                    )
                                )
                                AND
                                (
                                    jsonb_typeof(item->'week_days') IS NULL 
                                    OR (item->'week_days')::text = '[]' 
                                    OR (item->'week_days')::jsonb @> jsonb_build_array(EXTRACT(DOW FROM ${localizedTime}))
                                )
                                AND
                                (
                                    jsonb_typeof(item->'month_days') IS NULL 
                                    OR (item->'month_days')::text = '[]' 
                                    OR (item->'month_days')::jsonb @> jsonb_build_array(EXTRACT(DAY FROM ${localizedTime}))
                                )
                                AND
                                (jsonb_typeof(item->'action') IS NULL OR item->>'action' = ${action})
                                AND
                                (jsonb_typeof(item->'private') IS NULL OR (item->'private')::boolean = FALSE)
                            )
                        )
                    )
                )
            )
       `;
    }
}

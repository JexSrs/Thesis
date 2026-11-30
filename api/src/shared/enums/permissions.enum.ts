// Excerpt: the permissions of the Bridges and Files sets. A new organization gets its own copy of the default roles
// with their permissions, and changes them as it likes.

export const PermissionSetModules = {
    // … (the other modules of the CRM omitted)
    bridges: {name: 'Bridges'},
    files: {name: 'Files'},
} as const;

export type TPermissionSetModule = keyof typeof PermissionSetModules;

export type TPermissionEntry = {
    id: string;
    name: string;
    description: string;
    sets?: readonly TPermissionSetModule[];
    read?: true;
};

export const Permissions = {
    // … (the other permissions of the CRM omitted)

    // =================
    // Bridges
    // =================
    BRIDGE_GET: {id: "bridges.get", name: 'Get Bridges', description: 'View and list bridges.', sets: ['bridges'], read: true},
    BRIDGE_STATISTICS: {id: "bridges.statistics", name: 'Get Bridges Statistics', description: 'View aggregated statistics for bridges.', sets: ['bridges'], read: true},
    BRIDGE_CREATE: {id: "bridges.create", name: 'Create Bridges', description: 'Create new bridges.', sets: ['bridges']},
    BRIDGE_UPDATE: {id: "bridges.update", name: 'Update Bridges', description: 'Edit existing bridges.', sets: ['bridges']},
    BRIDGE_DELETE: {id: "bridges.delete", name: 'Delete Bridges', description: 'Delete bridges.', sets: ['bridges']},

    // =================
    // Files
    // =================
    FILES_GET: {id: "files.get", name: 'Get Files', description: 'View and list files.', sets: ['files'], read: true},
    FILES_STATISTICS: {id: "files.statistics", name: 'Get File Statistics', description: 'View aggregated statistics for files.', sets: ['files'], read: true},
    FILES_CREATE: {id: "files.create", name: 'Create Files', description: 'Upload new files.', sets: ['files']},
    FILES_UPDATE: {id: "files.update", name: 'Update Files', description: 'Edit existing files.', sets: ['files']},
    FILES_DELETE: {id: "files.delete", name: 'Delete Files', description: 'Delete files.', sets: ['files']},
    // … (the permissions for the organization's own storage buckets omitted)
} as const satisfies Record<string, TPermissionEntry>;

/** A single permission definition object (what `@ReqPerms(...)` receives). */
export type PermissionDefinition = (typeof Permissions)[keyof typeof Permissions];

export type PermissionId = PermissionDefinition['id'];

export const PermissionIds: PermissionId[] = Object.values(Permissions).map(p => p.id);

export type Permissions = PermissionId;

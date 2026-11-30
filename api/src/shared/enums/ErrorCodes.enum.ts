// Excerpt: the error codes the bridge and files code throws. Each goes out as the `code` of an `Exception`, with its
// HTTP status.
export class ErrorCodes {
    static GENERAL = {
        // … (others omitted)
        NOT_HANDLED: 'general.not-handled',
    };

    static BRIDGE = {
        NOT_FOUND: 'bridge.not-found',
        ACME_NOT_CONFIGURED: 'bridge.acme-not-configured',
        UNREACHABLE: 'bridge.unreachable',
        PAIRING_CODE_INVALID: 'bridge.pairing-code-invalid',
        OFFLINE: 'bridge.offline',
        TIMEOUT: 'bridge.timeout',
        COMMAND_FAILED: 'bridge.command-failed',
        FOLDER_TAKEN: 'bridge.folder-taken',
    }

    static FILE = {
        NOT_FOUND: 'file.not-found',
        BRIDGE_OUTSIDE: 'file.bridge-outside',
        BRIDGE_FOLDER: 'file.bridge-folder',
        BRIDGE_EXISTS: 'file.bridge-exists',
        BRIDGE_SYNCED_FOLDER: 'file.bridge-synced-folder',
        BRIDGE_OTHER_FOLDER: 'file.bridge-other-folder',
        // … (the codes for uploads and storage buckets omitted)

        FOLDER: {
            INTO_ITSELF: 'file.folder.into-itself',
            PATH_TOO_LONG: 'file.folder.path-too-long',
        },
    };

    static AUTH = {
        FAILED: 'auth.failed',
        INSUFFICIENT_PERMISSIONS: 'auth.insufficient-permissions',
        INSUFFICIENT_PERK: 'auth.insufficient-perk',
        INSUFFICIENT_QUOTA: 'auth.insufficient-quota',
        // … (others omitted)
    };

    // … (the codes of the other modules of the CRM omitted)
}

// The error codes this API answers with. Each goes out as the `code` of an `Exception`, with its HTTP status.
export class ErrorCodes {
    static GENERAL = {
        VALIDATION: 'general.validation',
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
    };

    static FILE = {
        NOT_FOUND: 'file.not-found',
        BRIDGE_OUTSIDE: 'file.bridge-outside',
        BRIDGE_FOLDER: 'file.bridge-folder',
        BRIDGE_EXISTS: 'file.bridge-exists',
        BRIDGE_SYNCED_FOLDER: 'file.bridge-synced-folder',
        BRIDGE_OTHER_FOLDER: 'file.bridge-other-folder',

        FOLDER: {
            INTO_ITSELF: 'file.folder.into-itself',
            PATH_TOO_LONG: 'file.folder.path-too-long',
        },
    };

    static AUTH = {
        FAILED: 'auth.failed',
        THROTTLED: 'auth.throttled',
    };
}

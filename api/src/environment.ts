import 'dotenv/config';
import {bool, cleanEnv, num, str} from 'envalid';

// Excerpt: the settings the bridge and files code reads. Defaults are placeholders; the deployments set the real values.
export const environment = cleanEnv(process.env, {
    // … (the other settings of the API omitted)

    FRONT_URL: str(), // https://portal.curifyapp.com
    FRONT_URL_MINI: str({default: ''}),

    // ==========================
    // Bridges
    // ==========================
    BRIDGE_PAIRING_TIMEOUT: num({default: 15 * 60 * 1000}),
    BRIDGE_TLS_ENABLED: bool({default: true}),
    BRIDGE_TLS_DOMAIN: str({default: 'lan.domain.com'}),
    BRIDGE_TLS_RENEW_DAYS: num({default: 30}),

    ACME_DIRECTORY_URL: str({default: 'https://acme-v02.api.letsencrypt.org/directory'}),
    ACME_CONTACT_EMAIL: str({default: 'admin@example.com'}),

    OPENDNS_ADMIN_URL: str({default: 'https://opendns-acme.domain.com'}),
    OPENDNS_ADMIN_TOKEN: str({default: ''}),
});

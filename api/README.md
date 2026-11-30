# Curify API: bridge and files excerpt

This folder is an excerpt of the private Curify API. The API is a NestJS 11 application that stores its data in PostgreSQL through Drizzle ORM, caches in Redis, searches through OpenSearch and talks to browsers and bridges over Socket.IO.

The excerpt holds only the parts that the diploma thesis describes: the API side of the files part of the Bridge system. A bridge is a program on a clinic computer. It mirrors the metadata of chosen local folders into the CRM's Files and serves the files themselves over the clinic's LAN; the files never leave the clinic.

The excerpt does not build or run on its own. Files keep their original paths (`src/...`), and their imports still point at the rest of the API (database connection, cache manager, billing, decorators, guards, shared utilities), which is not included. Where a file was cut down, each cut is marked with a comment that starts with `// …`. Files marked "excerpt" in the table below were trimmed; the others are copied whole.

## Files

| File | Role |
|---|---|
| `src/endpoints/bridges/bridges.controller.ts` | REST routes under `/bridges`: list, statistics, get, create pairing code, claim, heartbeat, sync, update, retry certificate, delete. |
| `src/endpoints/bridges/bridges.service.ts` | Pairing code in Redis, claim in one transaction, heartbeat kept in Redis for 24 h, sync upsert of file rows, folder changes, deletion. |
| `src/endpoints/bridges/bridges.module.ts` | NestJS module that wires the bridge controller, services, cron and socket gateway. |
| `src/endpoints/bridges/bridge-certificates.service.ts` | Issues and renews each bridge's TLS certificate in the background, one at a time per bridge (Redis lock), and reports its status. |
| `src/endpoints/bridges/crons/bridges.cron.ts` | Hourly certificate renewal and the OpenSearch sync of the bridge table. |
| `src/endpoints/bridges/dto/claim.dto.ts` | Body of `POST /bridges/claim`: `code`, `base_url`, `name`. |
| `src/endpoints/bridges/dto/create-bridge.dto.ts` | Body of `POST /bridges` (no fields of its own). |
| `src/endpoints/bridges/dto/heartbeat.dto.ts` | Body of `POST /bridges/heartbeat`: addresses, version, file counts, synced folders, sync error, TLS fingerprint, system. |
| `src/endpoints/bridges/dto/sync.dto.ts` | Body of `POST /bridges/sync`: `mode` (`full` or `incremental`), `files`, `deleted`, up to 150,000 each. |
| `src/endpoints/bridges/dto/search-bridges.dto.ts` | Query of `GET /bridges`, with the `online` filter. |
| `src/endpoints/bridges/dto/statistics-bridges.dto.ts` | Query of `GET /bridges/statistics`. |
| `src/endpoints/bridges/dto/update-bridge.dto.ts` | Body of `PATCH /bridges/:id`: name, description, folder in Files. |
| `src/endpoints/bridges/pagination/paginateBridges.ts` | SQL for the bridge list, filtered by organization and ABAC. |
| `src/endpoints/bridges/transformers/bridge.transformer.ts` | Bridge row to OpenSearch document. |
| `src/endpoints/bridges/sockets/bridge.socket.ts` | Socket.IO namespace `/bridges`: checks the bridge at connection, puts it in room `bridge:<id>`, records which socket it holds. |
| `src/endpoints/bridges/sockets/bridge-commands.service.ts` | Sends `command` (move or delete) to a bridge's room in batches of 200 and waits up to 60 s for its acknowledgement. |
| `src/endpoints/bridges/sockets/bridge-commands.module.ts` | Module that exports the command service to the bridges and files modules. |
| `src/endpoints/files/files.service.ts` | Excerpt. File search, signed LAN links (`signBridgeUrl`), rename and move (`placeFile`, `moveOnBridge`), deletion on the bridge (`deleteOnBridges`), folder rules. |
| `src/endpoints/files/files.controller.ts` | Excerpt. `GET /files`, `GET /files/:id`, `PATCH /files/:id`, `DELETE /files/:id`, `PATCH /files/folders`, `DELETE /files/folders`. |
| `src/endpoints/files/utils/bridge-paths.ts` | Converts between a path in Files (`/Reception PC/Scans/a.pdf`) and the path on the bridge (`/Scans/a.pdf`); folder ownership rules. |
| `src/endpoints/files/crons/files.cron.ts` | Excerpt. `OS_FILES_SYNC`: indexes changed file rows in OpenSearch every 3 hours. |
| `src/endpoints/files/transformers/file.transformer.ts` | File row to OpenSearch document, with `bridge_id` and `inode`. |
| `src/endpoints/files/dto/search-files.dto.ts` | Query of `GET /files`, including `path`, `bridge_id` and `inode`. |
| `src/endpoints/files/dto/update-file.dto.ts` | Body of `PATCH /files/:id`: name, description, path. |
| `src/endpoints/files/dto/update-folder.dto.ts` | Body of `PATCH /files/folders`: rename or move a folder. |
| `src/endpoints/files/dto/delete-folder.dto.ts` | Query of `DELETE /files/folders`: delete the files or move them elsewhere. |
| `src/endpoints/auth/device-auth.ts` | Excerpt. Socket handshake check for a bridge (`Authorization: <clientId>:<clientSecret>`), cached in Redis for 10 minutes. |
| `src/endpoints/users/sockets/users.socket.ts` | Excerpt. Socket.IO namespace `/users` for the portal: `data_reload`, and the `emit` used for `bridge_claimed` and `bridge_sync`. |
| `src/services/acme/acme.service.ts` | Let's Encrypt wildcard certificate `*.<subdomain>.<zone>` through DNS-01, with the NS delegation check and a 60 s wait for propagation. |
| `src/services/acme/opendns.service.ts` | Calls opendns's admin API (`POST`/`DELETE /acme-challenge`) with a Bearer token. |
| `src/services/acme/acme.module.ts` | Module for the two ACME services. |
| `src/services/authz/abac.service.ts` | Row-level access (ABAC): the SQL condition that filters rows by attributes, IAM grants and ownership. |
| `src/services/authz/authz.service.ts` | Excerpt. `hasBridgeAccess`, `hasFilesAccess`, `hasPermissions` and how a member's permissions are computed. |
| `src/shared/enums/permissions.enum.ts` | Excerpt. `BRIDGE_*` and `FILES_*` permissions. |
| `src/shared/enums/ErrorCodes.enum.ts` | Excerpt. `bridge.*`, `file.*` and `auth.*` error codes used here. |
| `src/shared/utils/time.ts` | Excerpt. `OPENSEARCH_CRON` and `formatToIso`. |
| `src/environment.ts` | Excerpt. Settings for pairing, TLS, ACME and opendns, with placeholder defaults. |
| `src/database/schemas/bridge/bridge.ts` | Drizzle table `bridge.bridge`: credentials, signing key, folder, sync summary, TLS fields, version. |
| `src/database/schemas/bridge/_schema.ts` | Postgres schema `bridge`. |
| `src/database/schemas/file/file.ts` | Drizzle table `file.file`, shared by uploaded and mirrored files; unique index on `(bridge_id, inode)`. |
| `src/database/schemas/file/_schema.ts` | Postgres schema `file`. |
| `src/database/schemas/acme/account.ts` | Drizzle table `acme.account`: the Let's Encrypt account key per directory URL. |
| `src/database/schemas/acme/_schema.ts` | Postgres schema `acme`. |
| `migrations/0000_thick_spectrum.sql` | Excerpt. Creates `bridge.bridge`, `acme.account` and `file.file` with `bridge_id` and `inode`. |
| `migrations/0077_blushing_pepper_potts.sql` | Excerpt. Replaces the inode index with the unique index `idx_file_bridge_inode`. |
| `migrations/0078_fantastic_manta.sql` | Adds `folder`, `signing_key`, `synced_at`, `sync` to `bridge.bridge`. |
| `migrations/0084_uneven_mephisto.sql` | Adds `version` to `bridge.bridge`. |
| `migrations/0132_natural_ultimates.sql` | Excerpt. UUIDv7 default ids for the three tables. |
| `migrations/0165_sticky_bushwacker.sql` | Excerpt. Paging index on `bridge.bridge`. |

The Drizzle schemas and migrations show only the bridge and ACME tables and the file columns that bridges use. `file.file` has more columns in the full API (storage bucket, record holder), added by migrations that are not part of this excerpt.

## How the pieces map to the thesis flows

### Pairing

1. A member with `BRIDGE_CREATE` calls `POST /bridges` (`BridgesController.create`, `@GlobalQuota('bridges')`). `BridgesService.create` makes an 8-character code and keeps it in Redis for `BRIDGE_PAIRING_TIMEOUT` (15 minutes).
2. The bridge calls `POST /bridges/claim`, a public route limited to 10 requests per minute. `BridgesService.claim` takes the code with `getdel`, so it works once.
3. In one transaction it inserts the bridge row and adds one to the `bridges` quota. The `client_secret` is stored as `crypt(secret, gen_salt('bf', 12))`.
4. The answer carries `client_id`, `client_secret`, `signing_key`, `allowed_origin`, `subdomain` and the `tls_*` fields.
5. The portal hears of it through `data_reload` and `bridge_claimed` (`UsersSocket`).

After pairing, REST calls carry `X-Client-Id` and `X-Client-Secret` (`BridgesService.getBridge`). The socket on `/bridges` carries `Authorization: <clientId>:<clientSecret>`, checked in `device-auth.ts`.

### Heartbeat

`POST /bridges/heartbeat` (`BridgesService.heartbeat`) keeps the body in Redis for 24 hours. A bridge counts as online when its last heartbeat is less than 5 minutes old (`ONLINE_WITHIN`). The answer carries `allowed_origin`, the `signing_key` when the bridge says it has none, and the certificate bundle when the bridge's fingerprint differs from the stored one.

### Sync

`POST /bridges/sync` (`BridgesService.sync`):

1. requires both the `bridges` and `files` perks;
2. locks the bridge row with `SELECT … FOR UPDATE`;
3. upserts files in chunks of 1000 with `ON CONFLICT (inode, bridge_id)`, so a renamed file keeps its row;
4. deletes rows a `full` sync did not touch, or the `deleted` inodes of an `incremental` one;
5. recomputes the `files` quota, and rolls the whole sync back when it added files past the quota;
6. emits `bridge_sync` (`started`, `progress`, `complete`) to the organization on `/users`.

The answer maps each inode to its file id. The sync writes only Postgres; `FilesCron` (`OS_FILES_SYNC`) indexes the rows in OpenSearch every 3 hours.

### Signed links

When files are listed or read, `FilesService.populateItems` gives each bridge file a link from `signBridgeUrl`: `<tls_base_url or base_url>/files?path&expires&user_id&sig`. The signature is HMAC-SHA256 with the bridge's `signing_key` over `path|expires|user_id`, valid for one hour. The bridge checks it itself; the API is not asked.

### Commands

Renaming, moving or deleting a bridge file from the portal (`PATCH /files/:id`, `DELETE /files/:id`, `PATCH /files/folders`, `DELETE /files/folders`) goes through `FilesService.placeFile`, `moveOnBridge` and `deleteOnBridges`. These call `BridgeCommands.send`, which emits `command` with `{id, type: move|delete, moves, paths, prune}` to room `bridge:<id>`, in batches of 200 with a 60-second acknowledgement timeout. The database changes only for the items the bridge acknowledged as done (for a delete, also those it reports as already gone). Errors: `bridge.offline` (409), `bridge.timeout` (504), `bridge.command-failed`, `file.bridge-exists`, and the folder rules `file.bridge-folder`, `file.bridge-outside`, `file.bridge-other-folder`, `file.bridge-synced-folder`.

### TLS

After a claim, `BridgeCertificates.start` issues a certificate in the background. `AcmeService.issueWildcardCert` checks that the zone is delegated (asking 1.1.1.1 and 8.8.8.8), orders `*.<subdomain>.<BRIDGE_TLS_DOMAIN>` from Let's Encrypt, publishes the DNS-01 challenge through `OpendnsService`, and waits up to 60 s for it to show in public DNS. `BridgesCron.renewCertificates` runs every hour and renews certificates that expire within `BRIDGE_TLS_RENEW_DAYS` (30). A Redis key per bridge stops two issuances for the same bridge from running at once. The bridge receives the certificate in the claim answer or in a heartbeat answer.

## Remaining routes and socket events

REST, `/bridges`: `GET /`, `GET /statistics`, `GET /:id`, `POST /`, `POST /claim`, `POST /heartbeat`, `POST /sync`, `PATCH /:id`, `POST /:id/certificate`, `DELETE /:id`.

REST, `/files` (in this excerpt): `GET /`, `GET /:id`, `PATCH /:id`, `DELETE /:id`, `PATCH /folders`, `DELETE /folders`.

Socket.IO `/bridges`: `health` from the bridge (on connecting and every 30 s), `command` to the bridge.

Socket.IO `/users`: `data_reload`, `bridge_claimed`, `bridge_sync` to the portal.

## Main dependencies

Versions as pinned in the full API's `package.json`:

| Package | Version |
|---|---|
| `@nestjs/common`, `@nestjs/core` | 11.2.8 |
| `@nestjs/websockets`, `@nestjs/platform-socket.io` | 11.2.8 |
| `@nestjs/schedule` | 12.0.2 |
| `socket.io` | 4.8.4 |
| `@socket.io/redis-adapter` | 8.3.0 |
| `acme-client` | 5.4.0 |
| `drizzle-orm` | 0.45.4 |
| `pg` | 8.23.1 |
| `redis` (node-redis client) | 6.3.1 |
| `@opensearch-project/opensearch` | 3.6.0 |
| `zod` / `nestjs-zod` | 4.6.7 / 5.5.0 |

This project was done in the context of my diploma thesis at the Computer Science Department, University of Crete, with supervisor Prof. Yannis Tzitzikas.

# Curify API: bridges and files

This is a small NestJS application that runs the bridge and files part of the Curify API. The Go agent in [`../bridge`](../bridge) pairs with it, mirrors the metadata of its folders into it, serves the files on the LAN through links it signs, and runs the move and delete commands it sends. The agent works against it unchanged.

The real Curify API is a large private monolith. This folder used to hold an excerpt of it that did not build. It now holds a self-contained version that keeps the logic, names, payloads and file layout of the excerpt (`src/endpoints/bridges/bridges.service.ts`, `sockets/bridge.socket.ts`, `sockets/bridge-commands.service.ts`, `src/endpoints/files/files.service.ts`, `utils/bridge-paths.ts`, `src/services/acme/*`, `src/database/schemas/...`) and leaves out the rest of the CRM.

## What is simplified

| In the real API | Here |
|---|---|
| Users, roles, permissions (`BRIDGE_*`, `FILES_*`), row-level access (ABAC), plan perks and quotas | One bearer token, `ADMIN_TOKEN`, guards every user-facing route and the `/users` socket. Whoever holds it may do everything. Signed file links carry the fixed `user_id` `admin`. |
| Many organizations; a bridge's organization comes from its row | One implicit organization. The claim answers its fixed id (`organizationId`), which the agent sends back as `x-organization-id`. |
| Search through OpenSearch, indexed by a cron every 3 hours | Search with Postgres `ILIKE` on the file name. No OpenSearch, no indexing cron. |
| `file.file` holds uploaded files and mirrored ones | Every row is a bridge's file. No uploads, storage buckets, links to patient records, tags or notes. |
| Socket.IO with the Redis adapter, several API pods | One API process; the default in-memory adapter. |
| A bridge's folder in Files can be moved apart from its name | A bridge's folder in Files is `/<name>/` (or `/<name> 2/` when taken) and follows the name when the bridge is renamed. |
| Ids default to `uuidv7()` (PostgreSQL 18) | Ids default to `gen_random_uuid()`, so PostgreSQL 16 and 17 work. |
| TLS certificates per bridge are on | The ACME and opendns code is kept but off by default (`BRIDGE_TLS_ENABLED=false`). Bridges then serve plain HTTP on the LAN, and nothing needs public DNS. |

Billing, mail, audit logs and everything else of the CRM are absent.

## Stack

Node.js 22, NestJS 11, TypeScript, PostgreSQL with Drizzle ORM (node-postgres) and pgcrypto, Redis (ioredis), Socket.IO (`@nestjs/platform-socket.io`), `@nestjs/swagger`, `@nestjs/throttler`, `@nestjs/schedule`, acme-client, zod with nestjs-zod. Tests use vitest. Dependency versions are pinned exactly in `package.json`, and `package-lock.json` is committed.

## HTTP routes

Swagger UI is at `/docs`, the OpenAPI document at `/docs-json`.

Routes marked "admin" need `Authorization: Bearer <ADMIN_TOKEN>`. Routes marked "bridge" need `X-Client-Id` and `X-Client-Secret` from the claim; the secret is checked on every call with pgcrypto's `crypt()` against its bcrypt hash.

| Route | Auth | What it does |
|---|---|---|
| `GET /healthz` | none | `{status: "ok"}` when Postgres and Redis answer. |
| `GET /bridges` | admin | The bridges, each with `online` (a heartbeat in the last 5 minutes), `connected` (holds its socket), `last_seen_at`, `version`, `synced_files`, `heartbeat` (addresses, folders, free space, OS) and `certificate`. |
| `GET /bridges/:id` | admin | One bridge, the same fields. |
| `POST /bridges` | admin | A pairing code: 8 upper-case characters, kept in Redis for `BRIDGE_PAIRING_TIMEOUT` (15 minutes). The code still open is returned again until it is used or expires. |
| `POST /bridges/claim` | none, 10 requests per minute | Body `{code, base_url, name}`. Consumes the code with Redis `GETDEL`, inserts the bridge, and answers `id`, `organizationId`, `allowed_origin`, `client_id` (32 characters), `client_secret` (32 characters, stored as `crypt(secret, gen_salt('bf', 12))`), `signing_key` (32 random bytes, hex), `subdomain` (the id without dashes), `tls_enabled` and the `tls_*` fields. Emits `bridge_claimed` and `data_reload`. |
| `POST /bridges/heartbeat` | bridge | Keeps the body in Redis for 24 hours. Answers `success`, `allowed_origin`, `signing_key` when the body says `has_signing_key: false`, and the certificate bundle when the bridge's `tls_fingerprint` differs from the stored one. |
| `POST /bridges/sync` | bridge | Body `{mode: full or incremental, files: [{path, name, size, content_type, inode, modified_at}], deleted: [inode]}`, up to 150,000 entries each. In one transaction it locks the bridge row (`SELECT … FOR UPDATE`), upserts files in chunks of 1000 with `ON CONFLICT (bridge_id, inode)`, then deletes the rows a `full` sync did not touch or the `deleted` identities of an `incremental` one. Answers `{success, files: [{path, deviceFileIno, fileId}], upserted, deleted}`; the agent writes each `fileId` into its `index.txt`. Emits `bridge_sync`. |
| `PATCH /bridges/:id` | admin | `{name}`. Its folder in Files follows the name, and its files' paths with it. Nothing changes on the bridge's computer. |
| `POST /bridges/:id/certificate` | admin | Starts issuing its certificate again now. Only with TLS on. |
| `DELETE /bridges/:id` | admin | Deletes the bridge and its file rows, forgets its cached socket credentials and drops its socket. |
| `GET /files` | admin | `path` browses a folder: its files, its `subfolders` (with file counts) and the `bridge` holding it. `search` matches file names with `ILIKE`, under `path` when given. Also `bridge_id`, `sort_by`, `order`, `limit` (up to 200), `offset`. |
| `GET /files/:id` | admin | A file with `bridge`, `bridge_path` (its path on the bridge), `url` and `download_url`. |
| `PATCH /files/:id` | admin | `{name, path}`: renames or moves a file inside its synced folder. |
| `DELETE /files/:id` | admin | Deletes a file on the bridge's computer. |
| `PATCH /files/folders` | admin | `{path, name, parent}`: renames or moves a folder inside a synced folder. |
| `DELETE /files/folders` | admin | `?path&delete_files=true` deletes a folder and its files; `delete_files=false&destination=…` moves its files there first. |

### Signed links

`url` is `<tls_base_url or base_url>/files?path=…&expires=…&user_id=admin&sig=…`, where `path` is the file on the bridge (`/Scans/2026/a.pdf`) and the address comes from the bridge's last heartbeat. `sig` is the hex HMAC-SHA256 of `path|expires|user_id`, keyed by the bridge's `signing_key`. The link works for one hour. `download_url` adds `download=1`, which is not signed and makes the browser save the file. The bridge checks the signature itself (`bridge/internal/httpx.VerifyHMAC`) and never asks the API.

### Paths

In Files each bridge has a folder of its own at the top (`/Reception PC/`), and each folder it syncs is a subfolder of it (`/Reception PC/Scans/`). The bridge knows a file by its path under the synced folder's name (`/Scans/2026/a.pdf`). `src/endpoints/files/utils/bridge-paths.ts` converts between the two.

### Commands and their errors

Every change to a file goes to the bridge first. The API emits `command` to the room `bridge:<id>` on `/bridges` with `{id, type: "move", moves: [{from, to, dir}], prune}` or `{id, type: "delete", paths, prune}`, in batches of 200, and waits up to 60 seconds for the acknowledgement `{items: [{path, ok, error}]}`. The database changes only for the items acknowledged with `ok` (and for deletes, also `not_found`).

| Code | Status | When |
|---|---|---|
| `bridge.offline` | 409 | The bridge holds no socket. |
| `bridge.timeout` | 504 | The bridge did not answer in 60 seconds. |
| `bridge.command-failed` | 409 | The bridge answered `invalid` or `failed`. |
| `file.bridge-exists` | 409 | Something by that name is already there on the computer. |
| `file.bridge-outside` | 409 | The destination is outside the bridge's folder. |
| `file.bridge-other-folder` | 409 | The destination is in another synced folder, which may be on another disk. |
| `file.bridge-synced-folder` | 409 | A synced folder is renamed, moved or removed on the bridge itself. |
| `file.bridge-folder` | 409 | A bridge's own folder follows its name and is not deleted from Files. |
| `file.not-found`, `bridge.not-found`, `bridge.pairing-code-invalid` | 404 | |
| `general.validation` | 400 | The body or query failed validation; `issues` says where. |
| `auth.failed` | 401 | No admin token, or a wrong one. |

## Socket.IO

Both namespaces are on the API's own port, path `/socket.io/`.

`/bridges`, for the agent. The handshake carries the headers `x-device-type: bridge`, `x-organization-id` and `Authorization: <clientId>:<clientSecret>`. A good check is cached in Redis for 10 minutes; a refusal is the connect error `unauthorized`. On connecting the bridge joins `bridge:<id>`, and any older socket of the same bridge is dropped.

| Event | Direction | Payload |
|---|---|---|
| `health` | bridge to API, on connecting and every 30 seconds | `{uptime}` |
| `command` | API to bridge, with an acknowledgement | see above |

`/users`, for the portal. The handshake carries `auth: {token: <ADMIN_TOKEN>}` or `Authorization: Bearer <ADMIN_TOKEN>`.

| Event | Payload |
|---|---|
| `data_reload` | `[{table: "bridge.bridge" or "file.file", event: "created", "updated" or "deleted", ids}]` |
| `bridge_claimed` | `{id, name}` |
| `bridge_sync` | `{id, mode, status: "started", "progress" or "complete", percent, total, upserted, deleted}` |

## Environment

`.env.example` lists them all. The API reads a `.env` in its working directory when there is one; variables already set win.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP and Socket.IO port. |
| `DATABASE_URL` | required | PostgreSQL 16 or 17. The migrations create the `pgcrypto` extension. |
| `REDIS_URL` | `redis://localhost:6379` | Redis 7. |
| `MIGRATE_ON_START` | `true` | Apply pending migrations from `migrations/` at start. With `false`, run `npm run migrations:migrate` yourself. |
| `ADMIN_TOKEN` | required, 16 characters or more | The bearer token of the user-facing routes and `/users`. |
| `PORTAL_ORIGIN` | `https://portal.curifyapp.com` | Comma-separated. CORS for HTTP and Socket.IO, and the `allowed_origin` bridges let fetch their files. |
| `BRIDGE_PAIRING_TIMEOUT` | `900000` | How long a pairing code works, in milliseconds. |
| `BRIDGE_TLS_ENABLED` | `false` | Issue a Let's Encrypt certificate `*.<subdomain>.<BRIDGE_TLS_DOMAIN>` for each bridge. Needs `OPENDNS_ADMIN_URL` too. |
| `BRIDGE_TLS_DOMAIN` | `lan.curifyapp.com` | The zone opendns serves. |
| `BRIDGE_TLS_RENEW_DAYS` | `30` | The hourly cron renews certificates that expire within this many days. |
| `ACME_DIRECTORY_URL` | Let's Encrypt production | Use the staging directory while testing. |
| `ACME_CONTACT_EMAIL` | `admin@curifyapp.com` | |
| `OPENDNS_ADMIN_URL`, `OPENDNS_ADMIN_TOKEN` | empty | opendns's admin API (`POST`/`DELETE /acme-challenge`) and its Bearer token. |

With TLS on, issuance after a claim runs in the background: the API checks the zone's NS delegation through 1.1.1.1 and 8.8.8.8, publishes the DNS-01 challenge through opendns, waits up to 60 seconds for it to appear, and stores the certificate on the bridge row. A Redis lock keeps two issuances for one bridge from running at once. The next heartbeat hands the certificate to the bridge.

## Run it

With Docker:

```sh
cp .env.example .env
# put a long random value in ADMIN_TOKEN, e.g. from: openssl rand -hex 24
docker compose up -d --build --wait
curl localhost:8080/healthz          # {"status":"ok"}
docker compose down -v               # stop, and delete the database volume
```

`docker-compose.yml` runs PostgreSQL 17, Redis 7 and the API, and publishes Postgres and Redis on `127.0.0.1` only. The API container applies the migrations as it starts.

On the host, with Postgres and Redis running (for example `docker compose up -d postgres redis`):

```sh
npm ci
npm run build && npm start     # or: npm run start:dev
```

The `Dockerfile` is a multi-stage build on `node:22-alpine` that runs as the `node` user on port 8080.

## Scripts

| Script | What it does |
|---|---|
| `npm run build` | Compiles to `dist/`. |
| `npm start` | Runs `dist/main.js`. |
| `npm run start:dev` | Runs from the sources and restarts on changes. |
| `npm test` | Unit tests. They need no database, Redis or network. |
| `npm run test:e2e` | The end-to-end test against a running API (`API_URL`, `ADMIN_TOKEN`). |
| `npm run e2e` | `test/e2e.sh`: starts the compose stack, runs the end-to-end test, takes the stack down. |
| `npm run migrations:generate` | Writes a migration from changes to `src/database/schemas`. |
| `npm run migrations:migrate` | Applies pending migrations to `DATABASE_URL`. |
| `npm run typecheck` | Type-checks sources and tests. |

## Tests

The unit tests in `test/unit` cover:

- the link signature, with vectors that the agent's own `VerifyHMAC` accepts (one uses the key and user of `bridge/internal/httpx/httpx_test.go`);
- the path mapping between Files and the bridge;
- the rows a sync writes, its chunks of 1000 and its answer;
- the command batches of 200, `prune` on the last batch, and the offline and timeout errors;
- the admin token check.

`test/e2e/bridge-flow.e2e.test.ts` plays a bridge over HTTP and Socket.IO with the agent's wire format: pairing and the one-use code, wrong credentials, heartbeats and the signing key, a full sync, a rename that keeps the file id, an incremental delete, search, signed links, a refused socket, commands for rename, move and delete with their acknowledgements, the `file.*` refusals, the offline refusal, renaming and deleting the bridge.

## Test with the real agent

Build the agent and pair it. `bridge pair`, `bridge folder add` and `bridge install` must run as root (Administrator on Windows):

```sh
cd ../bridge && go build -o /tmp/bridge ./cmd/bridge
CODE=$(curl -s -X POST localhost:8080/bridges -H "Authorization: Bearer $ADMIN_TOKEN" | jq -r .code)
sudo /tmp/bridge pair "$CODE" --api-url http://localhost:8080
sudo /tmp/bridge folder add ~/Documents/Scans --name Scans
sudo /tmp/bridge service        # the service loop in the foreground; or: sudo /tmp/bridge install
```

Without root, do what `bridge pair` does by hand. Post `{code, base_url: "http://<LAN IP>:<port>", name}` to `/bridges/claim`. Write a `config.json` with `api_base_url`, `bridge_id` (`id`), `organization_id` (`organizationId`), `client_id`, `client_secret`, `signing_key`, `allowed_origin`, `subdomain`, `bridge_port`, `version` and `folders: [{id, name, path}]`. Then run `bridge --config <path>/config.json service`, which needs no root and keeps `index.txt`, `logs/` and `tls/` next to that file.

Then check:

- `GET /bridges/<id>` shows `online: true` and `connected: true`, and `GET /files?bridge_id=<id>` lists the files.
- A file added to the folder appears within one scan (15 seconds). A file renamed on disk keeps its id.
- `curl "$(curl -s localhost:8080/files/<file id> -H "Authorization: Bearer $ADMIN_TOKEN" | jq -r .url)"` returns the file from the agent. Changing one character of `sig` returns 401, and an expired link returns 410.
- `PATCH /files/<file id>` with `{"name": "new.pdf"}` renames the file on disk. `DELETE /files/<file id>` deletes it.

## Layout

```
src/
  main.ts, app.module.ts, environment.ts, health.controller.ts
  database/            Drizzle connection, migrator, schemas (bridge.bridge, file.file, acme.account)
  endpoints/
    auth/device-auth.ts               the bridge's socket handshake check
    bridges/                          pairing, claim, heartbeat, sync, certificates, the /bridges socket and commands
    files/                            browse, search, signed links, rename, move, delete; utils/bridge-paths.ts, utils/sign.ts
    users/sockets/users.socket.ts     the /users socket
  services/acme/       Let's Encrypt (acme-client) and opendns's admin API
  services/redis/      Redis with JSON values
  shared/              admin token guard, error codes, exception filter
migrations/            drizzle-kit migrations: pgcrypto, then the tables
test/unit/, test/e2e/  vitest
```

This project was done in the context of my diploma thesis at the Computer Science Department, University of Crete, with supervisor Prof. Yannis Tzitzikas.

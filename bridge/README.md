# bridge

This project was done in the context of my diploma thesis at the Computer
Science Department, University of Crete, with supervisor Prof. Yannis Tzitzikas.

`bridge` is the local agent of the Curify Files feature. It runs as a system
service on a clinic's computer, mirrors the metadata of chosen local folders
(names, sizes, dates, never contents) into the Curify API, and serves the files
themselves to the Curify web app over the clinic's local network. The files
stay on the computer.

## What the agent does

1. Scans the synced folders every 15 seconds (`--scan-interval`), or at once
   when something asks for a scan. The scan reads `stat()` results only: no
   file contents and no filesystem notifications. It skips hidden files
   (unless `--include-hidden` is set), symbolic links, other filesystems
   mounted inside a folder and names that contain a newline.
2. Compares the scan with `index.txt` and sends the difference to
   `POST /bridges/sync` (see "Sync").
3. Serves files over the LAN on links that the API signs with HMAC-SHA256 (see
   "LAN API"). The agent checks the signature itself with the key it received
   from the API; it does not ask the API.
4. Keeps a Socket.IO connection to the API's `/bridges` namespace and carries
   out the move, rename and delete commands that members start from the web
   app (see "Commands from Curify").
5. Sends a heartbeat to `POST /bridges/heartbeat` every 30 seconds, and picks
   up the per-bridge TLS certificate from the reply.
6. Runs as a system service (launchd, systemd or the Windows Service Control
   Manager) that restarts when it exits unexpectedly.

## Quick start

Unpack the program anywhere and run, as root or Administrator:

```sh
sudo ./bridge install                     # copy to /opt/curify/bridge, register and start the service
sudo ./bridge pair <code>                 # the 8-character code shown in Curify
sudo ./bridge folder add /path/to/files   # a folder to sync
```

A service installed before pairing waits, and starts working once the bridge
is paired. Running the program with no arguments (or double-clicking it) opens
the setup wizard instead (see "Setup wizard").

## Commands

`--config <path>` overrides the location of `config.json` for any command.

| Command | Root / Administrator | Description |
| --- | --- | --- |
| `install [--force]` | yes | Copy the program into the install directory, register the service and start it. A newer copy replaces the installed one; an older copy is refused unless `--force` is given. On Windows it also adds the firewall rule "Curify LAN Bridge". |
| `pair <code> [--api-url <url>]` | yes | Claim a pairing code and save the credentials in `config.json`. The default API is `https://api.curifyapp.com`. Before claiming, the agent picks a free port between 6500 and 7500 if it has none. |
| `folder list` | no | List the synced folders. |
| `folder add <path> [--name <name>]` | yes | Sync another folder. |
| `folder rename <name\|path> <new name>` | yes | Change a folder's name in Files. Nothing on disk changes. |
| `folder remove <name\|path>` | yes | Stop syncing a folder. Its files leave Files; nothing on disk changes. |
| `configure [flags]` | yes | Set `--bridge-port`, `--scan-interval`, `--include-hidden` and `--log-dir`, then restart the service. |
| `status` | no | Print pairing, serving addresses, last heartbeat, folders, paths and the service state. |
| `preview` | no | Show what the next sync would send, without contacting the API. |
| `resync` | yes | Delete `index.txt`, so the next scan sends a full sync. |
| `logs [-n N] [--follow]` | no | Print the last lines of the local service log and follow new ones. |
| `restart` | yes | Stop the service and start it again. |
| `version` | no | Print the program's version. |
| `uninstall` | yes | Stop and remove the service. The install directory and its state stay. |
| `setup` | yes | Open the setup wizard. |
| `service` | (service manager) | Hidden. The entry point the service manager runs. |

## Folders

A bridge syncs up to 50 folders. In Files the bridge has a top-level folder of
its own, and each synced folder is a subfolder of it, under a name of 1 to 255
characters that is unique ignoring case (a taken name gets " 2", " 3", ...).
`/Users/anna/Scans/2026/a.pdf` in the folder named "Scans" is
`/Scans/2026/a.pdf` to the API, in the sync, in commands and in download links.

Folders may not overlap, and may not contain the agent's own files. They are
compared after resolving symbolic links, ignoring case on macOS and Windows.
The service reads `config.json` again within 2 seconds of a change, so
`folder add`, `rename` and `remove` apply without a restart.

A file's identity is `<folder id>:<inode>`, where the folder id is the first 4
bytes of the SHA-256 of the folder's path. On Windows the volume serial number
and the NTFS file index stand in for the inode. A file keeps its identity when
a drive is mounted again under another device number. A folder that cannot be
read (an unplugged drive, for example) keeps its files in Files until it is
back.

## Sync

`index.txt` holds what the API was last told. Its first line is
`bridge index v3`, followed by one line per file, sorted by path:

```
size,modUnix,fileID,mime,apiFileId,path
```

The path is the last column because it may contain commas. The file is written
atomically (temporary file and rename).

Each scan is compared with the index:

| Change on disk | Sent to the API |
| --- | --- |
| New path | Entry in `files` |
| Same path, different size or modification time | Entry in `files` |
| Path gone | Its identity in `deleted` |
| Same identity and size at one new path | Entry in `files` with the same `inode` and the new path (a move or rename) |

The request body is:

```json
{
  "mode": "full",
  "files": [{"path": "/Scans/a.pdf", "name": "a.pdf", "size": 1024, "content_type": "application/pdf", "inode": "1a2b3c4d:9876", "modified_at": "2026-11-02T10:00:00Z"}],
  "deleted": ["1a2b3c4d:1234"]
}
```

`mode` is `full` when there is no `index.txt` (the first sync, or after
`resync`) and `incremental` otherwise. The reply maps each `inode` to the file's
id in Curify, which the agent writes into the index. When the sync fails, the
index is not saved, so the next scan sends the same difference again, and the
error goes out with the next heartbeat.

## LAN API

The service listens on `0.0.0.0:<bridge_port>`. It has two endpoints and changes
nothing on disk.

| Endpoint | Description |
| --- | --- |
| `GET\|HEAD /files?path&expires&user_id&sig[&download=1]` | Sends a file. `sig` is the hex HMAC-SHA256 of `path\|expires\|user_id` keyed with the bridge's `signing_key`; links are valid for one hour. `download=1` sends the file as an attachment. Range requests work (`http.ServeContent`). |
| `GET\|HEAD /healthz` | `{"ok":true}` while the listener is up. |

`/files` answers 401 for a missing or wrong signature, 410 for an expired link,
503 while the bridge has no signing key yet, 404 for a file that isn't there or
a folder that isn't synced, and 400 for a path that leaves its folder: `..`,
backslashes, drive letters and symbolic links that lead outside are refused.

CORS allows only the exact origins in `allowed_origin` (never `*`), and the
agent answers Chrome's Private Network Access preflight requests for them.

With a certificate, the agent serves HTTPS (TLS 1.2 or later) on the same port
at `https://<lan-ip-with-dashes>.<subdomain>.lan.curifyapp.com:<port>`, for
example `192-168-1-50.<subdomain>.lan.curifyapp.com`. Public DNS resolves that
name to the LAN address. Until the certificate arrives, the agent serves plain
HTTP. The listener restarts with a backoff of 1 to 30 seconds if it stops.

## Commands from Curify

When a member moves, renames or deletes a bridge file in the web app, the API
sends a `command` event on the `/bridges` socket and waits for the
acknowledgement before it changes its database:

```json
{"id": "...", "type": "move", "moves": [{"from": "/Scans/a.pdf", "to": "/Scans/2026/a.pdf"}]}
{"id": "...", "type": "delete", "paths": ["/Scans/a.pdf"], "prune": "/Scans"}
```

The acknowledgement lists the outcome of each item:

```json
{"items": [{"path": "/Scans/a.pdf", "ok": true}]}
```

An item fails with `not_found`, `exists`, `invalid` or `failed`. The agent
refuses to move a file out of its synced folder, to rename or delete a synced
folder itself, to overwrite anything, to move a folder into itself and to
delete a directory. `prune` removes the folders left empty afterwards. The last
64 command ids are remembered, so a resent command is answered without running
it again. Commands leave `index.txt` as it is: the scan that follows finds the
change and syncs it.

The socket authenticates with the headers `x-device-type: bridge`,
`x-organization-id` and `Authorization: <client_id>:<client_secret>`. It sends a
`health` event on connecting and every 30 seconds, and reconnects with a backoff
of 5 to 30 seconds (5 minutes when the API refuses the credentials).

## Heartbeat

Every 30 seconds, and at once when a sync result or the folders change, the
agent sends `version`, `base_url`, `msdns_url`, `tls_base_url`,
`tls_fingerprint`, `has_signing_key`, `files`, `skipped`, `free_bytes`,
`folders[{name, path, free_bytes}]`, `sync_error`, `sync_error_at`, `os`, `arch`
and `hostname`. The reply carries `allowed_origin`, the `signing_key` when the
agent has none, and the TLS certificate and key when the fingerprint the agent
sent differs from the API's.

## Files in the install directory

`install` copies the program to `/opt/curify/bridge` (`C:\opt\curify\bridge` on
Windows). The state lives there too, whichever copy of the program runs:

| Path | Contents |
| --- | --- |
| `config.json` | API address, bridge and organization ids, `client_id`, `client_secret`, `signing_key`, `allowed_origin`, folders, port and scan settings. Plain JSON, mode `0600`, in a directory with mode `0700`. On Windows the directory is limited to SYSTEM and Administrators. |
| `index.txt` | The sync index, format `bridge index v3` (see "Sync"). |
| `logs/` | `bridge.log`, rotated at 10 MiB with 3 old copies. `configure --log-dir` moves it. |
| `tls/` | `key.pem` (`0600`), `cert.pem` and `meta.json` of the per-bridge certificate. |

## Setup wizard

`sudo ./bridge setup` (or the program run with no arguments) serves a local
page on `127.0.0.1`, on a free port between 7700 and 7799, and opens it in the
browser. Every request that changes something needs a CSRF token generated for
that run. The page lets the user install the service, pair it, choose the
folders to sync, preview the next sync, read the local log and change the
settings. Each action runs the matching CLI command.

## Build and test

Go 1.23 or later, no cgo.

| Target | Description |
| --- | --- |
| `make build` | Build `bridge` for the current system. |
| `make build-all` | Cross-compile for macOS, Linux and Windows (amd64, arm64, and armv7 on Linux) into `dist/`. |
| `make package` | `build-all` plus `.tar.gz` archives for macOS and Linux. |
| `make install [INSTALL_DIR=...]` | Build and copy the binary (default `/opt/curify/bridge`). |
| `make tidy`, `make fmt`, `make clean` | `go mod tidy`, `gofmt -w .`, remove build output. |

Tests:

```sh
go vet ./...
go test -race ./...
```

The CI workflow (`.github/workflows/build.yaml`) runs both, then builds every
platform. The Windows builds embed a manifest that requests Administrator
rights (`cmd/bridge/resource_windows_*.syso`, see `packaging/windows/README.md`).

## License

MIT, see `LICENSE`.

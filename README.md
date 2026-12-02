# Bridge: a secure bridge between local clinic files and a cloud CRM

**Ασφαλής Γέφυρα Τοπικών Αρχείων σε Cloud CRM: Μια Αρχιτεκτονική Μηδενικής Εμπιστοσύνης (Zero-Trust) για τοπική διατήρηση δεδομένων και κεντρικό έλεγχο πρόσβασης**

This project was done in the context of my diploma thesis at the Computer Science Department, University of Crete, with supervisor Prof. Yannis Tzitzikas.

| | |
|---|---|
| Author | Georgios Andredakis (csd4358) |
| Supervisor | Prof. Yannis Tzitzikas |
| Committee member | Michalis Mountantonakis |
| Development period | 12 July 2026 to 20 November 2026 |

## The problem

Clinics produce medical files on their own computers: scans, imaging exams, reports saved by medical devices and local software. Those files have to stay on the clinic's premises, while the staff's daily work moves to cloud software such as the Curify CRM. The staff then has two separate places to look: the CRM for the patient, and the folders of some computer in the clinic for the patient's files.

## What was built

Bridge lets the staff find, open and organize the clinic's local files from inside the Curify CRM. The content of the files never reaches the cloud.

- A small **agent** (Go) runs as a service on a computer of the clinic. It scans the folders it is given every 15 seconds, reading only metadata (name, size, dates, type), and sends the changes to the API. A file's identity is its inode within its folder, so a renamed or moved file keeps its CRM id, its tags and its links to patients.
- The **API** (NestJS) stores the metadata in the same table as the files uploaded to the CRM, so mirrored files appear in Files, in search and on patient records like any other file.
- When a user opens a file, the API signs a link (HMAC-SHA256, valid for one hour) to the agent's LAN address. The browser downloads the file **directly from the agent over the clinic's network**. The agent checks the signature itself, without asking the API.
- The connection is HTTPS with a publicly trusted certificate, although the agent has only a private IP. Each bridge gets a Let's Encrypt wildcard certificate for `*.<bridge id>.lan.curifyapp.com`. **opendns** answers a name such as `192-168-1-50.<bridge id>.lan.curifyapp.com` with the IP written in the name, and serves the DNS-01 challenges for the certificates.
- Moving, renaming and deleting files from the CRM are sent to the agent as commands over Socket.IO. The agent runs them on disk and acknowledges each one, and only then does the API update the database.
- Pairing a new agent takes an 8-character code from the portal, valid for 15 minutes and usable once, entered in the agent's local setup wizard or with `bridge pair <code>`.

All access decisions (permissions per role, row-level access, plan perks and quotas) are taken by the API. The agent only checks signatures and runs acknowledged commands inside its own folders.

## Repository layout

| Folder | Contents | Builds on its own |
|---|---|---|
| [`bridge/`](bridge/) | The agent, in Go: folder scanning and sync, the LAN file server, commands, pairing, heartbeat, TLS, the service and the setup wizard. With unit tests. | yes |
| [`opendns/`](opendns/) | The authoritative DNS server for `lan.curifyapp.com`, in Go, with its admin API for ACME challenges. With unit tests and a Dockerfile. | yes |
| [`api/`](api/) | A simplified, runnable version of the bridge and files part of the Curify API (NestJS, PostgreSQL/Drizzle, Redis, Socket.IO): pairing, heartbeat, sync, signed links, commands and certificate issuance. One admin token stands in for the CRM's users and roles; the rest of the CRM is private. With unit and end-to-end tests, a Dockerfile and a docker compose stack. | yes, see [`api/README.md`](api/README.md) |
| [`deploy/`](deploy/) | Kubernetes manifests for opendns and the API, and the full build and deployment instructions. | |

The web application (the Curify portal, React) is described in the thesis but is not part of this repository.

## Build and test

```sh
# Bridge agent (Go 1.23+)
cd bridge && go vet ./... && go test -race ./... && make build

# opendns (Go 1.25+)
cd opendns && go vet ./... && go test -race ./... && make build

# API (Node.js 22)
cd api && npm ci && npm run build && npm test
```

Deployment on Kubernetes, the DNS delegation and the installation of the agent in a clinic are described step by step in [`deploy/README.md`](deploy/README.md).

## Technologies

- **Agent:** Go, kardianos/service (launchd, systemd, Windows SCM), cobra, a hand-written Socket.IO v4 client.
- **API:** Node.js 22, NestJS 11, PostgreSQL with Drizzle ORM and pgcrypto, Redis, Socket.IO, acme-client. The full Curify API also uses OpenSearch and the Socket.IO Redis adapter.
- **DNS:** Go with miekg/dns, Redis for the TXT records.
- **Infrastructure:** Kubernetes (k3s), Traefik, Let's Encrypt.

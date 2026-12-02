# Build and deploy

The central part of the system runs on Kubernetes (Curify uses k3s with Traefik as the ingress controller). The bridge agent does not: it is a single binary that runs as a service on a computer inside each clinic.

| Component | Where it runs | Built from |
|---|---|---|
| API | Kubernetes, `deploy/api/` | `api/` |
| PostgreSQL, Redis | Kubernetes, `deploy/data/` (or your own) | official images |
| opendns | Kubernetes, `deploy/opendns/` | `opendns/` |
| Bridge agent | each clinic's computer | `bridge/` |

The manifests use the namespace `curify-production`, the domain `curifyapp.com` and the image registry `registry.example.com/curify`. Change these to your own values. `203.0.113.10` stands for the cluster's public IP address.

To try the system on one computer first, without Kubernetes, see "Run locally" at the end.

## Requirements

- A Kubernetes cluster (tested with k3s) with `kubectl` 1.27 or later. `kubectl apply -k` uses the built-in kustomize.
- Traefik v3 as the ingress controller, with an ACME resolver named `letsencrypt` for the API's own certificate.
- A default StorageClass for the PostgreSQL volume (k3s has `local-path`), or your own PostgreSQL 16+ and Redis 7.
- Docker, to build the images. Go 1.23 or later, to build the bridge.
- For HTTPS between browsers and bridges (optional, see `BRIDGE_TLS_ENABLED`): a public IP that accepts UDP and TCP on port 53, and control of the parent DNS zone (`curifyapp.com`) to delegate `lan.curifyapp.com`.

## 1. Build the images

From the repository root:

```sh
docker build -t registry.example.com/curify/api:0.1.0 api
docker push registry.example.com/curify/api:0.1.0

docker build -t registry.example.com/curify/opendns:0.1.0 opendns
docker push registry.example.com/curify/opendns:0.1.0
```

The image names and tags are set in the `images:` block of `deploy/api/kustomization.yaml` and `deploy/opendns/kustomization.yaml`. Use `kustomize edit set image` or edit the files. If the registry is private, create a pull secret in the namespace and add it to both Deployments as `imagePullSecrets`.

## 2. Secrets

```sh
kubectl apply -f deploy/namespace.yaml
NS=curify-production

PG_PASSWORD=$(openssl rand -hex 16)
kubectl -n $NS create secret generic postgres-secret --from-literal=POSTGRES_PASSWORD="$PG_PASSWORD"

OPENDNS_TOKEN=$(openssl rand -hex 32)
kubectl -n $NS create secret generic opendns-secret --from-literal=OPENDNS_ADMIN_TOKEN="$OPENDNS_TOKEN"
```

Copy `deploy/api/secret.example.yaml` to a file outside the repository and fill it in:

- `DATABASE_URL`: `postgres://curify:<PG_PASSWORD>@postgres:5432/curify` with the password above.
- `ADMIN_TOKEN`: a long random string (`openssl rand -hex 24`). It is the API's only user credential: whoever has it can pair bridges and open, move and delete their files.
- `PORTAL_ORIGIN`: the origin of the web application that calls the API.
- `OPENDNS_ADMIN_TOKEN`: the same value as `$OPENDNS_TOKEN`. To start without opendns, set `BRIDGE_TLS_ENABLED` to `"false"` and skip steps 3, 4 and 6.

```sh
kubectl -n $NS apply -f api-secret.yaml
```

## 3. Traefik entrypoints for DNS

Traefik must accept DNS traffic on port 53, so its Deployment needs two more entrypoints and the matching ports:

```yaml
# container args
- --entrypoints.dns-udp.address=:53/udp
- --entrypoints.dns-tcp.address=:53/tcp

# container ports (hostPort when Traefik binds the node's IP directly, as on k3s)
- name: dns-udp
  containerPort: 53
  hostPort: 53
  protocol: UDP
- name: dns-tcp
  containerPort: 53
  hostPort: 53
  protocol: TCP
```

`deploy/opendns/ingressroute.yaml` routes these two entrypoints to the opendns Service. On a cluster with a LoadBalancer you can instead change the `opendns` Service to `type: LoadBalancer` with only the two port-53 ports, and drop the IngressRoutes. Port 8080 (the admin API) must stay inside the cluster in both cases: whoever can reach it can obtain certificates for the zone.

If the cluster is behind a router, forward UDP/53 and TCP/53 from the public IP to the node that runs Traefik.

## 4. Delegate the zone

At the DNS provider of `curifyapp.com` create two records, without any proxying (Cloudflare: "DNS only"):

| Type | Name | Value |
|---|---|---|
| `A` | `ns.opendns` | `203.0.113.10` |
| `NS` | `lan` | `ns.opendns.curifyapp.com` |

From then on, every name under `lan.curifyapp.com` is answered by opendns. `OPENDNS_GLUE` in `deploy/opendns/configmap.yaml` must contain the same public IP.

## 5. Deploy

```sh
kubectl apply -k deploy/data
kubectl -n $NS rollout status statefulset/postgres
kubectl -n $NS rollout status deploy/redis

kubectl apply -k deploy/opendns
kubectl -n $NS rollout status deploy/opendns

kubectl apply -k deploy/api
kubectl -n $NS rollout status deploy/api
```

The API applies its pending SQL migrations when it starts (`MIGRATE_ON_START`), so a new version needs no separate step. It runs as **one replica**: it holds the bridges' Socket.IO connections in its own process, and a command to a bridge must leave from the pod that holds that bridge's socket.

## 6. Check

```sh
curl -fsS https://api.curifyapp.com/healthz
curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" https://api.curifyapp.com/bridges

# opendns, when TLS is enabled
dig @203.0.113.10 lan.curifyapp.com SOA +short
dig @1.1.1.1 192-168-1-50.test.lan.curifyapp.com A +short     # 192.168.1.50
```

The API's routes can also be tried from Swagger UI at `https://api.curifyapp.com/docs`.

## 7. Build and install the bridge agent

The bridge is not deployed on Kubernetes. Build it for each platform:

```sh
cd bridge
make build-all        # dist/bridge_<version>_{darwin,linux,windows}_<arch>
go vet ./... && go test -race ./...
```

Get a pairing code from the API (valid for 15 minutes):

```sh
curl -fsS -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://api.curifyapp.com/bridges
```

On the clinic's computer, as root or Administrator:

```sh
sudo ./bridge setup                              # local wizard on 127.0.0.1: folder, preview, install, pair
# or without the wizard:
sudo ./bridge install
sudo /opt/curify/bridge/bridge pair <CODE> --api-url https://api.curifyapp.com
sudo /opt/curify/bridge/bridge folder add /path/to/scans
/opt/curify/bridge/bridge status
```

The program installs itself in `/opt/curify/bridge` (Windows: `C:\opt\curify\bridge`) and keeps all its state there: `config.json`, `index.txt`, `logs/` and `tls/`. It runs as a launchd, systemd or Windows service that restarts on failure. Its files then appear under `GET /files`, and `GET /files/:id` returns a signed link that opens the file from any computer on the clinic's network.

With TLS enabled, the bridge's address has the form `https://192-168-1-50.<bridge id without dashes>.lan.curifyapp.com:<port>`. Until its certificate arrives, and always with TLS disabled, the bridge serves plain HTTP.

## Run locally

`api/docker-compose.yml` starts PostgreSQL, Redis and the API on one computer:

```sh
cd api
cp .env.example .env          # set ADMIN_TOKEN
docker compose up -d --build --wait
curl -fsS localhost:8080/healthz
```

A bridge on the same computer or network pairs with `--api-url http://<that computer's IP>:8080`. `npm run e2e` runs the end-to-end tests against this stack and removes it afterwards. `api/README.md` describes the routes, the settings and a full test with a real bridge.

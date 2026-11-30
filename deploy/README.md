# Build and deploy

The central part of the system runs on Kubernetes (Curify uses k3s with Traefik as the ingress controller). The bridge agent does not: it is a single binary that runs as a service on a computer inside each clinic.

| Component | Where it runs | Built from |
|---|---|---|
| opendns | Kubernetes, `deploy/opendns/` | `opendns/` in this repository |
| API | Kubernetes, `deploy/api/` | the private Curify API (`api/` here is an excerpt, see `api/README.md`) |
| Bridge agent | each clinic's computer | `bridge/` in this repository |

The manifests use the namespace `curify-production`, the domain `curifyapp.com` and the image registry `registry.example.com/curify`. Change these to your own values. `203.0.113.10` stands for the cluster's public IP address.

## Requirements

- A Kubernetes cluster (tested with k3s) with `kubectl` 1.27 or later. `kubectl apply -k` uses the built-in kustomize.
- Traefik v3 as the ingress controller, with an ACME resolver named `letsencrypt` for the API's own certificate.
- PostgreSQL with the `pgcrypto` extension, Redis and OpenSearch, reachable from the namespace. Any installation works. Their addresses go in `deploy/api/secret.example.yaml`.
- A public IP that accepts UDP and TCP on port 53.
- Control of the parent DNS zone (`curifyapp.com`), to delegate `lan.curifyapp.com`.
- Go 1.23 or later to build the bridge, and Docker to build the opendns image.

## 1. Build the images

```sh
# opendns (from the repository root)
docker build -t registry.example.com/curify/opendns:0.1.0 opendns
docker push registry.example.com/curify/opendns:0.1.0
```

The API image is built from the full Curify API repository with its own `Dockerfile` (Node 22, `npm run build`, started by `start.sh`). The image also contains `migrations/` and `drizzle.config.ts`, which the migration Job uses.

```sh
docker build -t registry.example.com/curify/api:1.0.0 <path to the Curify API repository>
docker push registry.example.com/curify/api:1.0.0
```

The image names and tags are set in the `images:` block of each `kustomization.yaml`. Use `kustomize edit set image` or edit the file.

If the registry is private, create a pull secret in the namespace and add it to both Deployments as `imagePullSecrets`.

## 2. Traefik entrypoints for DNS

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

## 3. Delegate the zone

At the DNS provider of `curifyapp.com` create two records, without any proxying (Cloudflare: "DNS only"):

| Type | Name | Value |
|---|---|---|
| `A` | `ns.opendns` | `203.0.113.10` |
| `NS` | `lan` | `ns.opendns.curifyapp.com` |

From then on, every name under `lan.curifyapp.com` is answered by opendns. `OPENDNS_GLUE` in `deploy/opendns/configmap.yaml` must contain the same public IP.

## 4. Secrets

```sh
kubectl apply -f deploy/namespace.yaml

TOKEN=$(openssl rand -hex 32)
kubectl -n curify-production create secret generic opendns-secret \
  --from-literal=OPENDNS_ADMIN_TOKEN="$TOKEN"
```

Copy `deploy/api/secret.example.yaml` to a file outside the repository, fill in the database, Redis and OpenSearch settings, set `OPENDNS_ADMIN_TOKEN` to the same `$TOKEN`, and apply it:

```sh
kubectl -n curify-production apply -f api-secret.yaml
```

## 5. Deploy

```sh
# opendns and its Redis
kubectl apply -k deploy/opendns
kubectl -n curify-production rollout status deploy/opendns

# API: migrations first, then the pods
kubectl -n curify-production delete job api-migrate --ignore-not-found
kubectl -n curify-production apply -f deploy/api/migrate-job.yaml   # after setting its image to the same tag
kubectl -n curify-production wait --for=condition=complete job/api-migrate --timeout=15m
kubectl apply -k deploy/api
kubectl -n curify-production rollout status deploy/api
```

`migrate-job.yaml` is not part of the kustomization, so set its `image:` to the same tag as the API by hand (or run it with `kubectl kustomize` after adding it to `resources`). Run the migrations before every new API version.

## 6. Check

```sh
# opendns answers from the public IP and through public resolvers
dig @203.0.113.10 lan.curifyapp.com SOA +short
dig @1.1.1.1 192-168-1-50.test.lan.curifyapp.com A +short     # 192.168.1.50

# the API is up
curl -fsS https://api.curifyapp.com/healthz
```

After a bridge is paired, its card in the portal shows it ONLINE, and within a few minutes REACHABLE over HTTPS. Its address has the form `https://192-168-1-50.<bridge id without dashes>.lan.curifyapp.com:<port>`. Until the certificate arrives the bridge serves plain HTTP.

## 7. Build and install the bridge agent

The bridge is not deployed on Kubernetes. Build it for each platform:

```sh
cd bridge
make build-all        # dist/bridge_<version>_{darwin,linux,windows}_<arch>
go vet ./... && go test -race ./...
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

The pairing code comes from the portal (Local Setup → Add Device → Generate Pairing Code) and is valid for 15 minutes. The program installs itself in `/opt/curify/bridge` (Windows: `C:\opt\curify\bridge`) and keeps all its state there: `config.json`, `index.txt`, `logs/` and `tls/`. It runs as a launchd, systemd or Windows service that restarts on failure.

The other computers of the clinic need nothing installed. They open the files from the portal in the browser.

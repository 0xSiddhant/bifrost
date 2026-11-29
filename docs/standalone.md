# The standalone site

Bifrost has two client builds (PLAN-35):

- **The hub** (`npm run build`, `client/dist/`): the whole app, served by the Bifrost server on your LAN.
- **The standalone site** (`./bifrost build --standalone`, `client/dist-standalone/`): only what works in a browser on its own, with no Bifrost server at all. It is meant for a public machine, so the tools you use daily are one URL away from anywhere.

## What it has, and what it doesn't

| Works in the standalone site | Needs the hub |
|---|---|
| Runestone, Edda, Groot, Atlas (edit, format, export, "Download instead" of saving) | Saving to the Pensieve, the Pensieve itself, shared document links |
| Variant, Loki (transforms, regex, the sandboxed runner in your own browser) | Brotli (compression runs on the server) |
| Saga (present a dropped `.md` or `.pdf`) | Send, Receive, Hermes, Accio, Nimbus, Portkey, Wardens |
| Every Diagon Alley toolbox tool | The Join Bifrost QR |
| Themes, and Heimdall with this browser's own settings | Heimdall's household settings, stats and history |

Anything that needs the hub explains itself instead of failing: a link or button to it shows **"The Bifröst is closed"**, with "Download instead" where there is a local copy to offer. The bundle cannot reach a server: every request path is compiled out of it, and `./bifrost build --standalone` fails if one survives (`scripts/check-standalone.ts`).

Heimdall opens by the same shortcut and taps as on the hub, with **no PIN**: there is no server to check one against, and a PIN checked in the browser would protect nothing. Its sections (theme, the shortcut and taps, Sky Relics, Loki's run policy, the screensaver, About) are stored in this browser's `localStorage` under `bifrost.local.*`, and say so.

## Run it locally

No Docker needed to try it or work on it:

```bash
./bifrost dev --standalone   # Vite dev server in standalone mode, hot reload: http://localhost:5173
./bifrost preview            # build dist-standalone/, then serve exactly that: http://localhost:4173
```

Neither starts a Bifrost server, and none is needed: the standalone build has no proxy and no request path to one, so anything hub-only shows "The Bifröst is closed", exactly as the deployed site does. Running `npm run dev` (the hub) at the same time is fine: since PLAN-36 the hub's dev server holds `PORT` (4646) and these keep Vite's own ports.

To serve it from this Mac to the LAN the way the hub is served, run `./bifrost start --standalone` (or `./bifrost service pm2 --standalone`, or `sh scripts/start-pm2.sh --standalone`; no `.env` change): the web host serves `dist-standalone/` on `PORT` with the container's exact rules, forwards nothing, and answers for `bifrost.local`.

`./bifrost preview` serves the real build output, so it is the one to check before deploying. It falls back to the app for any unknown path, a little more loosely than the container's nginx (which 404s a missing `/assets/` file); the e2e `standalone` project serves the build with the container's exact rules (`e2e/support/static-server.ts`). The baked defaults come from your root `.env`, as they do for every build.

## Run it in Docker

The site is a container: static files behind `nginx-unprivileged`, running as a non-root user on port 8080, read-only, with every capability dropped. Its nginx has no `proxy_pass` anywhere, so not even the web server can reach a backend.

### On this machine, in one command

```bash
./bifrost docker up standalone              # build, then serve on http://localhost:8080
./bifrost docker up standalone --port 9000  # another port
./bifrost docker logs standalone            # follow nginx
./bifrost docker down standalone            # stop and remove it
```

The container runs with the same lockdown as below (read-only, every capability dropped, no new privileges) and restarts with Docker. It publishes its port on every interface, so other devices on your network can open `http://<this machine>:8080` too. Build arguments go after `--`: `./bifrost docker up standalone -- --build-arg LOKI_EXECUTION_ENABLED=false`. `--no-build` restarts the image already built.

Without `node_modules`, the same with plain Docker:

```bash
docker build -f docker/standalone.Dockerfile -t bifrost-standalone:latest .
docker run -d --name bifrost-standalone --restart unless-stopped \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -p 9000:8080 bifrost-standalone:latest       # http://localhost:9000
```

### Behind your reverse proxy

It is built to sit behind the reverse proxy you already run, beside your other containers:

- **No published port.** It `expose`s 8080 and joins your proxy's Docker network.
- **Nothing that collides:** no fixed container name, no host port, no volume.

```bash
# The network your reverse proxy (Caddy, Traefik, nginx-proxy, …) is on:
docker network ls
BIFROST_DOCKER_NETWORK=proxy docker compose -f compose/standalone.yml up -d --build
```

Then point the proxy at `bifrost-standalone:8080` for the public hostname, with TLS at the proxy. For example, with Caddy:

```caddyfile
tools.example.com {
    reverse_proxy bifrost-standalone:8080
}
```

No proxy on the machine? Uncomment the `ports:` line in `compose/standalone.yml` instead.

### Behind a host nginx

A VPS whose nginx runs on the host itself (not in Docker) reaches the container on a loopback port instead of a Docker network. Run the container on `127.0.0.1` only, so nothing but the host nginx can reach it:

```bash
docker build -f docker/standalone.Dockerfile -t bifrost-standalone:latest \
  --build-arg STANDALONE_SITE_URL=https://tools.example.com .
docker run -d --name bifrost-standalone --restart unless-stopped \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -p 127.0.0.1:8002:8080 bifrost-standalone:latest
```

Then a server block for the public hostname, and `certbot --nginx -d tools.example.com` to add HTTPS to it:

```nginx
server {
    listen 80;
    server_name tools.example.com;

    location / {
        proxy_pass http://127.0.0.1:8002;
        # HTTP/1.1, or the container sends nothing compressed (below).
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Once certbot has added `listen 443 ssl;`, add `http2 on;` beside it (nginx 1.25.1 or later; older versions write `listen 443 ssl http2;`): the page loads about twenty files at once, and HTTP/2 fetches them over one connection.

**Keep `proxy_http_version 1.1`.** The container's nginx compresses only HTTP/1.1 requests that carry no `Via` header (`gzip_http_version` and `gzip_proxied`, the defaults), and that holds for the prebuilt `.gz` files too. nginx's `proxy_pass` speaks HTTP/1.0 unless told otherwise and adds no `Via`, so the line above is all it needs. A proxy that adds `Via` gets the files uncompressed.

### Compression

The build writes a gzip (level 9) and a Brotli copy beside every text file (PLAN-40), and the container's nginx sends the `.gz` with `gzip_static`, so nothing is compressed per request and the files are as small as gzip gets: the entry chunk (306 KB) arrives as 96 KB, against 109 KB from on-the-fly gzip at nginx's default level 1 (82 KB with Brotli). nginx-unprivileged has no Brotli module, so the `.br` files are there for the hub's web host and for `./bifrost start --standalone`, which serve Brotli to a browser that accepts it. Check what arrives:

```bash
curl -sS -H 'Accept-Encoding: gzip' -o /dev/null -D - https://tools.example.com/ | grep -i content-encoding
```

### Behind Cloudflare

With the hostname proxied through Cloudflare (the orange cloud), Cloudflare sits between visitors and your nginx, and changes what a Lighthouse report of the site shows.

**What passes through unchanged:**

- **The caching.** `/assets/` comes back `public, max-age=31536000, immutable` and is served from Cloudflare's cache on a repeat (`cf-cache-status: HIT`); the pages come back `no-cache` and are fetched from your server each time, so a new deploy shows on the next load. Since PLAN-41 each page carries the shell's styles inline (about 9 KB gzipped). The container's nginx answers a revalidation of an unchanged page with a `304` and no body (checked with this config for PLAN-41); whether a repeat visit reaches it with the validators depends on Cloudflare passing them through, which is worth a look in the browser's network panel after a deploy.
- **The compression.** Cloudflare passes a gzipped response from the origin straight to visitors, so the level-9 `.gz` files are exactly what visitors download. It re-compresses only an uncompressed response (with Brotli), which is why there is no Brotli at this edge: it would mean giving up compression whenever the site runs without Cloudflare, or a custom nginx build.

**What it adds, each a switch in the Cloudflare dashboard and your call:**

- **Bot Fight Mode / JavaScript Detections** injects a script into every page (`/cdn-cgi/challenge-platform/…/jsd/main.js`). It is behind all three deprecation warnings in a Lighthouse report's Best Practices (Shared Storage, `StorageType.persistent`, Protected Audience), a request Cloudflare caches for only four hours, and main-thread time on every load. Bifrost can't remove it: a clean run of the same build without Cloudflare has no deprecation warning at all (PLAN-41). **On the Free plan, JavaScript Detections can't be turned off while Bot Fight Mode is on**, so clearing the warnings means turning Bot Fight Mode off: in the dashboard, Security → Settings, filter by *Bot traffic*, then Bot Fight Mode. Paid plans can keep Super Bot Fight Mode and turn its JavaScript Detections off alone. That gives up Cloudflare's bot challenge on the site, which is the trade to weigh; Cloudflare renames these menus from time to time, so go by the setting's name.
- **Web Analytics** with automatic setup (Analytics & Logs → Web Analytics) adds Cloudflare's RUM beacon (`static.cloudflareinsights.com`): the report's legacy-JavaScript item and a second request on every load.

**Keep Rocket Loader off** (Speed → Optimization). It rewrites the page's `<script>` tags to defer them, and this app's module scripts and modulepreloads are not tested under it.

[docs/performance.md](performance.md#reading-a-report-of-the-public-site) says how to read a report of the site with those scripts in it.

### Settings are build arguments

Everything the site starts from is **baked in when the image is built**: the editor size caps, Loki's run policy, the screensaver's defaults, and Heimdall's shortcut and tap count. Vite writes them into the JavaScript, so a runtime `environment:` or `docker run -e` arrives too late and changes nothing.

Set them under `build.args` in `compose/standalone.yml` (the defaults are `.env.example`'s), then rebuild:

```yaml
args:
  LOKI_EXECUTION_ENABLED: 'false'   # ship the site with the runner off
  HEIMDALL_TAP_COUNT: '9'
```

A visitor can still change their own Loki, screensaver and Heimdall settings in their own browser; the build arguments are where every browser starts.

`BIFROST_COMMIT` sets the commit Heimdall's About shows. The image has no `.git`, so without it About reads `unknown`.

## Search engines

The standalone site is public, so the build writes what search engines and link previews read. Each page that works without a hub gets its own HTML file: the home page, Ollivanders, Diagon Alley, Runestone, Variant, Edda, Groot, Atlas, Loki, Saga, and each Diagon Alley tool. Every file has its own title, description, canonical link, Open Graph and Twitter tags, structured data, and a short summary with links to the other pages, which only a browser or crawler without JavaScript shows (with JavaScript, the app replaces it before it is ever painted). The build also writes `robots.txt`, `sitemap.xml` and `404.html`. Hub-only pages such as Hermes, Accio or a saved document's link are not among them: nginx answers them with `404.html` and a 404 status, so they are never indexed, and the app in that page still explains them. The list lives in `client/src/core/seo.ts`.

**Set `STANDALONE_SITE_URL` before a public deploy.** Canonical links, `og:url`, the preview image and the sitemap need the site's absolute address, so the build reads its origin (`https://tools.example.com`, no path) from that build argument. Behind your proxy, `compose/standalone.yml` takes it from the shell:

```bash
STANDALONE_SITE_URL=https://tools.example.com BIFROST_DOCKER_NETWORK=proxy \
  docker compose -f compose/standalone.yml up -d --build
```

or write it into `build.args` there in place of the `${STANDALONE_SITE_URL?…}` line, so every rebuild keeps it. Compose refuses to run with it unset, so a public deploy cannot forget it; `STANDALONE_SITE_URL=` (empty) builds without the four on purpose. On this machine without a proxy: `./bifrost docker up standalone -- --build-arg STANDALONE_SITE_URL=https://tools.example.com`. Outside Docker, `./bifrost build --standalone` reads it from `.env`. Without it the build still succeeds and warns, and the pages ship without those four. A malformed value fails the build.

After the first deploy, add the site to Google Search Console and Bing Webmaster Tools, and submit `https://<your site>/sitemap.xml` in each.

## Deploy a published image

Every release publishes the site as an image, so a server pulls it instead of pulling the code and building. `.github/workflows/publish-image.yml` starts when `release.yml` publishes a GitHub Release (so the version bump, the tag and the Release have all succeeded). It builds `docker/standalone.Dockerfile`, runs `scripts/standalone-smoke.sh` on the result, checks that `sitemap.xml` carries the public origin, and only then pushes to GitHub Container Registry as `ghcr.io/0xsiddhant/bifrost-standalone`. A `chore:` or `docs:` merge produces no release, so no image.

| Tag | It is |
|---|---|
| `2.3.0` | that release, exactly |
| `2.3` | the newest patch release of 2.3 |
| `latest` | the newest release (only a real release moves it) |
| `sha-abc1234` | the commit it was built from |

It builds for `linux/amd64`. A server whose `uname -m` says `aarch64` needs `platforms: linux/amd64,linux/arm64` in both build steps of the workflow.

**There is nothing to configure at run time**, for the reason under "Settings are build arguments" above. The workflow passes `STANDALONE_SITE_URL` (the repository variable of that name, else `https://bifrost.0xsiddhant.com`) and `BIFROST_COMMIT`; another build argument goes under `build-args` in the workflow's two build steps, and reaches the site with the next release. Publishing needs no secret of your own: the job pushes with its `GITHUB_TOKEN`.

**Make the package public once.** The first push creates it, private. The image holds only the public site's files, so on github.com open your profile's Packages → `bifrost-standalone` → Package settings → Change visibility → Public, and a server pulls it without logging in. To keep it private, run `docker login ghcr.io` on the server once with a token that has `read:packages`.

### On the server: one script

`scripts/deploy-standalone.sh` is the `docker run` this site has always used (read-only, no capabilities, `no-new-privileges`, a `/tmp` tmpfs, published on loopback only), with a pull in front and a check behind. It needs Docker and nothing else, not even this repository:

```bash
bash scripts/deploy-standalone.sh 2.3.0     # a release; no argument means latest
curl -fsSL https://raw.githubusercontent.com/0xSiddhant/bifrost/main/scripts/deploy-standalone.sh | bash -s -- 2.3.0
ssh me@server 'bash -s -- 2.3.0' < scripts/deploy-standalone.sh    # from your own machine; what the workflow runs
```

It pulls the image (a failed pull leaves the running container alone), stops the running container and **renames it rather than deleting it**, starts the new one on `127.0.0.1:8003`, and asks nginx inside it for the home page for up to 30 seconds. Healthy, it deletes the old container. Not healthy, it prints the new container's log, removes it, and **starts the old container again, as it was run** (a hand-run one on another port included), then exits 1, so the site is never left on a build that does not answer. Exit 2 means the old one did not come back either. The container is named `bifrost-standalone`. `BIFROST_HOST_PORT`, `BIFROST_CONTAINER` and `BIFROST_IMAGE` change the port, the name and the image. `./bifrost docker deploy 2.3.0` runs it from a checkout.

**Pointing nginx at it.** The container listens on **8003**, so the host nginx's `proxy_pass` names `http://127.0.0.1:8003` (the rest of the server block is the one under "Behind a host nginx"; keep `proxy_http_version 1.1`). From a container run by hand on 8002 the first time, with no gap in the site:

```bash
# 1. beside the old container, which keeps serving on 8002
BIFROST_CONTAINER=bifrost-standalone-new bash scripts/deploy-standalone.sh 2.3.0
# 2. in the site's server block: proxy_pass http://127.0.0.1:8003;
sudo nginx -t && sudo systemctl reload nginx
# 3. retire the old one and give the new one the usual name
docker rm -f bifrost-standalone && docker rename bifrost-standalone-new bifrost-standalone
```

After that, a deploy is the script alone: nginx never changes.

### Deploy it after every release

The workflow's second job, `deploy`, runs that script on your server over ssh once the image is pushed, for a release only (a manual run publishes a trial tag and deploys nothing). It does nothing until you turn it on, because it needs credentials only you can create:

```bash
ssh-keygen -t ed25519 -N '' -C 'bifrost deploy' -f bifrost-deploy     # on your computer
ssh-copy-id -i bifrost-deploy.pub deploy@your.server                  # or append it to ~/.ssh/authorized_keys
ssh-keyscan -t ed25519 your.server                                    # compare the key with the one your host shows you
```

Then, under the repository's Settings → Secrets and variables → Actions:

| Kind | Name | Value |
|---|---|---|
| Secret | `DEPLOY_HOST` | the server's address |
| Secret | `DEPLOY_USER` | the user to log in as; it must be allowed to run `docker` |
| Secret | `DEPLOY_SSH_KEY` | the whole private key file, `bifrost-deploy` |
| Secret | `DEPLOY_KNOWN_HOSTS` | the `ssh-keyscan` output, so the connection is refused for any other server |
| Variable | `DEPLOY_ENABLED` | `true` |
| Variable | `DEPLOY_SSH_PORT` | only if ssh is not on 22 |

Membership of the `docker` group is root on that machine, so give this key its own user and keep it for this. A failed deploy, including a rollback, turns the job red.

### Or from a Docker panel

A panel that takes a compose file can run the image instead: `compose/standalone.image.yml` is the same container (default `127.0.0.1:8003`; `BIFROST_HOST_PORT` and `BIFROST_IMAGE_TAG` change the port and the tag). Paste it into the panel, or give it the file's raw URL on `main`. It has `pull_policy: always`, so a redeploy pulls `latest`. Use the script or the panel for a given port, not both. Locally, `docker compose -p bifrost-standalone -f compose/standalone.image.yml up -d`.

### Trying it before a release

Actions → Publish image → Run workflow, on a branch (the workflow file must be on the repository's default branch to be listed): it pushes `:<branch>` and `:sha-<7>`, never `latest`, and deploys nothing. Then `bash scripts/deploy-standalone.sh <branch>` on the server runs it. Run it on a tag to republish that release.

## Update it

Running a published image? `bash scripts/deploy-standalone.sh` (above) is the update. To build from the checkout instead:

```bash
git pull
STANDALONE_SITE_URL=https://tools.example.com BIFROST_DOCKER_NETWORK=proxy \
  docker compose -f compose/standalone.yml up -d --build
```

Compose stops with a message if `STANDALONE_SITE_URL` is unset, unless it is written into `build.args`.

Hashed assets are cached forever and the app shell never, so a browser picks up the new build on its next load.

## Check it

```bash
docker compose -f compose/standalone.yml ps     # STATUS should read (healthy)
scripts/standalone-smoke.sh bifrost-standalone:latest  # what CI runs on every PR
```

The smoke script runs the image the way the compose file does, then checks the shell, that `/runestone` is its own prerendered page, that a deep link and `/api/health` answer with the 404 page and a 404 (proof that nothing behind it is a backend), `robots.txt`, gzip, a hashed asset's cache headers, and the healthcheck. Through your proxy, open `/runestone` and refresh it: the page should load with its own tab title. Open `/robots.txt` and `/sitemap.xml` too: the sitemap's addresses should start with your public origin.

## Logs

The standalone site sends no logs anywhere: the client's log sink is a no-op in this build. A later plan adds a small log service as another container on the same network (PLAN-99).

# Performance

Two kinds of measurement: how the **server** holds up under load (the load harness, below) and how fast a **page** loads in a browser ([Page load](#page-load)).

## The load harness

`npm run test:load` measures the **built** server under load (PLAN-34). It starts the production entries on scratch storage and OS-assigned ports, the API (`node --import server/dist/otel.js server/dist/bootstrap.js`) behind the web host (`node web/dist/bootstrap.js`) as production runs them since PLAN-36, seeds the hub through the web host, runs one profile, reads the API's own `/metrics` while it does, samples the web host's RSS with `ps` (it has no `/metrics`), then prints a table and writes `load-results/<profile>-<timestamp>.json`.

It is **on demand, never a CI gate** (see [Why it is not in CI](#why-it-is-not-in-ci)). Run it before a release or after a change that could affect speed or memory, on the machine Bifrost actually runs on.

```bash
npm run build                                  # the harness runs dist, not the source
npm run test:load                              # the load profile: every scenario, 20 connections × 20 s
npm run test:load -- --profile stress          # where is the knee?
npm run test:load -- --profile spike           # does it recover from a burst?
npm run test:load -- --profile soak            # 60 minutes: does it leak?
npm run test:load -- --profile fanout          # 200 SSE listeners, 4 × 1 GB streams, a Brotli round trip
```

### Profiles

| Profile  | Question                              | What it does                                                                                                                                       | Default                                     |
| -------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `load`   | What does normal look like?           | Every read, write and mixed scenario at a fixed connection count, one after the other                                                              | 20 connections × 20 s per scenario (~9 min) |
| `stress` | Where is the knee?                    | The mixed scenario at 10 → 20 → 50 → 100 → 200 → 500 → 1000 connections, until p99 > 1 s or more than 1% of requests go wrong                      | 20 s per step                               |
| `spike`  | Does it recover?                      | A one-connection probe runs throughout: 10 s alone, 10 s beside the mixed scenario at 10× the load connections, 30 s alone again                   | 200 connections in the burst                |
| `soak`   | Does it leak or drift?                | The mixed scenario at half the load connections; `/metrics` every 15 s; a straight line fitted to memory after a 10-minute warm-up                 | 60 minutes, 10 connections                  |
| `fanout` | What do connections and streams cost? | SSE listeners and 20 saves; concurrent large uploads, each read back as two `Range` halves; a folder archive; a Brotli round trip at the input cap | 200 listeners, 4 × 1 GB uploads             |

**Scenarios** (in `load`, `stress` and `spike`):

- **Read:** `/api/v1/health`, `/api/v1/capabilities`, each document kind's legacy and paged list, a document by slug, a raw document, the Accio and Portkey paged lists, and `/go/:slug` redirects (not followed, and each one counts a hit).
- **Write:** create → update → delete triples for a runestone, an Accio link and a go-link. Every body and slug is unique, so writes never collide on a 409, and each triple leaves the database the size it found it.
- **Mixed:** 80% reads and 20% writes (36 reads drawn across the read scenarios and three write triples per cycle).

**Seeding**, before every profile and through the API only: 2,000 documents across the four kinds (1–200 KB, log-uniform), 1,000 Accio links, 500 go-links, 20 download files and 2 folders. Its own throughput is the first line of the report.

### Flags

| Flag                                                      | Default      | Meaning                                                                                         |
| --------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| `--profile <name>`                                        | `load`       | `load`, `stress`, `spike`, `soak` or `fanout`                                                   |
| `--connections <n>`                                       | 20           | Load connections; stress ramps on its own steps, spike uses 10×, soak ½                         |
| `--duration <s>`                                          | 20           | Seconds per scenario (`load`) or per step (`stress`)                                            |
| `--minutes <n>` / `--warmup-minutes <n>`                  | 60 / 10      | Soak length, and the samples before the warm-up ends are not fitted                             |
| `--baseline <file>`                                       | —            | Compare against an earlier result: a ±% column, ⚠ on a move the wrong way past 10%              |
| `--strict`                                                | off          | Exit non-zero when the baseline comparison flags a regression                                   |
| `--log-level <level>`                                     | `trace`      | Override `LOG_LEVEL`, to measure trace logging's cost as a difference instead of guessing it    |
| `--contract <off\|fallback>`                              | `fallback`   | `API_CONTRACT_CHECK`. `strict` is refused: it validates every response with ajv                 |
| `--server-dist <path>`                                    | this build   | Run another build: a checkout (or its `server/dist`) with `server/dist` and `client/dist` built |
| `--keep`                                                  | off          | Keep the scratch storage for a post-mortem; its path is printed                                 |
| `--direct`                                                | off          | The API alone, no web host in front: compare with a normal run to measure the hop (PLAN-36)     |
| `--sse-listeners <n>`, `--uploads <n>`, `--upload-mb <n>` | 200, 4, 1024 | Fan-out sizes, for a smaller machine                                                            |

**Measured as configured.** Every `.env` value stays at its production default, including `LOG_LEVEL=trace`, because that is what the household runs. The only overrides are the three per-IP rate limits (lifted to 1,000,000/min: they exist to stop abuse and would turn every write into a 429 measurement) and the contract mode. The result file lists every override.

**Safety.** The harness takes no storage root and no port: it always uses a fresh `mkdtemp` storage and an OS-assigned port, so it cannot be pointed at `storage/` or at the running instance. `--storage-root`, `--port` and `--url` are refused. The stream scenarios check free space first and refuse below 3× the bytes they will write. Nothing leaves the machine: every Accio link is saved with a title (so nothing is fetched) on a loopback discard port.

### Reading a result

```
scenario                               conns  req/s  p50 ms  p90 ms  p99 ms  max ms    MB/s  bad
read: health                              20   8109     2.0     3.0     7.0    15.0    1.72    0
```

- **req/s**: completed requests per second, averaged over the scenario.
- **p50 / p90 / p99 / max**: latency percentiles in milliseconds, from the client's side: the time a request waited for the server, including queueing behind the other connections.
- **MB/s**: response bytes per second.
- **bad**: 5xx responses, connection errors, timeouts (no answer in 10 s) and responses whose status the scenario does not expect. Any of these fails the run.
- **server metrics**: resident memory, heap used, event-loop lag p99 and open handles, from `/metrics`, first sample → last (and the peak).
- **summary**: each profile's own verdict. `stress` gives the last connection count that held and why the next broke; `spike` the pre-spike p99, the bound it must return under (20% above it, or 5 ms, whichever is larger), how long after the burst a 2 s window of probe requests was back under it, and the probe's p99 for every second of the run (`probeBySecond` in the result file); `soak` the memory growth in MB/min after the warm-up; `fanout` the SSE delivery p50/p99/max (from the moment a save is sent to the moment each listener reads its event), the memory per listener, the stream throughput and the RSS high-water mark.

**Exit codes.** `0` when every request was correct. `1` on any correctness failure: a 5xx, a connection error, a timeout, an unexpected status, a soak leak past 1 MB/min, a spike that never recovers or fails after recovering, or (with `--strict`) a flagged regression. `2` when the arguments are wrong. The breaking step of `stress` is the one exception: its timeouts are how it broke. Its 5xx responses still fail the run.

The client and the server share the machine, so at high connection counts the harness itself competes for CPU. The numbers describe the pair, which is fine for comparing two builds on one machine and wrong for quoting as the server's absolute capacity.

### Comparing two builds

`--baseline` compares a run with an earlier result. `--server-dist` runs the same workload against another build. Together they compare any two commits on one machine:

```bash
git worktree add /tmp/bifrost-before <commit>          # the build to compare against
(cd /tmp/bifrost-before && npm ci && npm run build)

npm run build
npm run test:load -- --server-dist /tmp/bifrost-before  # before
npm run test:load -- --baseline load-results/load-<before timestamp>.json   # after, with the ±% column

git worktree remove --force /tmp/bifrost-before         # git worktree list shows only the main checkout
```

A build from before PLAN-36 has no web host, so `--server-dist` runs it as the one process it was; compare it with this build both through the web host (what production pays now) and with `--direct` (the API's own change).

Latencies are whole milliseconds, so a ⚠ on a single-digit p50 (1 → 2 ms reads +100%) is one rounding step, not a regression; judge the req/s and the larger latencies. Run the two back to back, on an otherwise idle machine, and compare like with like: the same `--contract` and `--log-level`. A build from before PLAN-32b ignores `API_CONTRACT_CHECK`, so compare it against both `off` (the serializer's own effect) and `fallback` (what production pays today).

### Why it is not in CI

Throughput on a home server depends on what else the machine is doing, and on a shared CI runner on its neighbours. A threshold tight enough to catch a real 15% regression flaps on that noise, and a loose one catches nothing; a gate that flaps gets deleted. So the harness fails only on **correctness under load**, which is not noisy, and reports regressions for a person to judge. `--strict` turns them into a failure when you want one.

Results are never committed (`load-results/` is gitignored): they describe one machine on one day, and a committed baseline would be wrong on every other machine. Keep your own baseline file between runs.

## Page load

How fast a page appears is measured with Lighthouse, on demand, the way PLAN-40 took its before and after numbers. It is not a CI gate, for the reason above: two clean runs a minute apart differed fivefold in blocking time on the same machine. What CI checks instead is what makes a page slow, exactly: the **bundle budget** (`client/bundleBudget.ts`) fails either build when the first load (the entry chunk and everything it imports statically, which `index.html` modulepreloads, plus their CSS) holds a module from `highlight.js`, `marked`, `dompurify`, `qrcode`, `mermaid`, `pdfjs-dist` or CodeMirror, or when its gzipped size passes the budget written in that file. Since PLAN-41 the first load's CSS has a figure of its own too: it is the shell's stylesheet, inlined into every HTML file, and a page's or panel's own styles belong in a stylesheet that page or panel imports. A change that needs more raises the figure in the same PR. Every build prints both: `first load: 108.7 KB gzipped of a 133.0 KB budget, its CSS 9.1 KB of 10.1 KB`.

### Measuring

- **A clean browser.** Extensions inject scripts that land in the report as if they were Bifrost's (an ad blocker and a cookie-banner detector were most of one report's blocking time and every "unminified JavaScript" item). Use an Incognito window, or the CLI, which starts its own profile:

  ```bash
  npx lighthouse@13.5.0 http://bifrost.local:4646/ --output=json --output-path=hub-1.json \
    --chrome-flags="--headless=new"
  ```

- **The mobile preset**, Lighthouse's default: a mid-range phone on a slow 4G link, with a 4× slower CPU.
- **The median of three runs**, never one.
- **One Lighthouse version for a before and its after**, named beside the numbers: scores move between major versions. When a newer version is all you have, take the before numbers again with it.
- **The pages:** the hub's `/`, and the standalone site's `/` and `/runestone` (served as it is deployed: `./bifrost docker up standalone`, or the web host's `--standalone` mode).
- **The theme matters.** A first visit lands on the built-in default theme (Yule since 2026-11-21, Halloween before it), whatever colour scheme headless Chrome prefers. To check contrast in another theme, open the page with that theme picked; Lighthouse's colour-contrast audit is axe-core's `color-contrast` rule, which can be run in any theme from a browser script.

### Reading the audits

The performance score is Lighthouse's five metrics (First Contentful Paint, Speed Index, Largest Contentful Paint, Total Blocking Time, Cumulative Layout Shift) and nothing else. The audits listed under them weigh nothing: a red one says where bytes or time go, not that the score is lower for it. Here is what the ones a report of this app shows mean, read from Lighthouse 13's own source (PLAN-41):

- **Render-blocking requests** fails while any request that blocks rendering, such as a stylesheet `<link>`, finishes before the first paint. Module scripts don't block. Since PLAN-41 there is none: the shell's styles are inline, and each page's own stylesheet arrives with its chunk.
- **Reduce unused CSS** lists a stylesheet, an inline `<style>` included, when its unused share times its compressed size passes 10 KiB. The shell's styles are about 9 KB gzipped, so they stay under it. A page's own stylesheet listed here holds rules for states the page wasn't in when measured.
- **Reduce unused JavaScript** lists a script when more than 20 KiB of it (compressed) never ran, counted per function. The entry chunk stays on the list: React DOM and React Router alone leave about 30 KiB unrun on a first render (hydration, other event types, data routers), and only a different framework would change that. Read the figure, not the colour. PLAN-41 took it from about 47 KiB on the public site by loading the sky's relic drawings after the first render.
- **Network dependency tree** fails when any chain has two requests or more: the HTML, plus anything high-priority it starts that isn't a preload. The entry script alone is such a chain, so this audit fails for this app, as it does for nearly any site that loads a script. Read the longest chain and what is in it instead. Since PLAN-41 every chain is two requests long, and none passes through a stylesheet.
- **Uses deprecated APIs** is a Best Practices audit, and that category does count it. On the public site it is Cloudflare's bot-detection script, not Bifrost (below).

### Reading a report of the public site

A site behind Cloudflare carries Cloudflare's own scripts, and a report counts them as the site's. Read them apart, and write down which Cloudflare features were on when the report was taken (see [docs/standalone.md, Behind Cloudflare](standalone.md#behind-cloudflare)):

- `/cdn-cgi/challenge-platform/…/jsd/main.js` is Bot Fight Mode / JavaScript Detections. All three deprecation warnings (Shared Storage, `StorageType.persistent`, Protected Audience) come from it, and they are the whole Best Practices deduction. On Cloudflare's Free plan only turning Bot Fight Mode off removes it ([docs/standalone.md](standalone.md#behind-cloudflare)).
- `static.cloudflareinsights.com/beacon.min.js` is Web Analytics. It is the legacy-JavaScript item and a second request on every load.

### PLAN-40's numbers

Lighthouse 13.5.0, mobile preset, headless, median of three, on this repository's Linux dev container (the hub through its web host; the standalone build behind nginx with `docker/nginx-standalone.conf`):

| Page | Before | After |
|---|---|---|
| Hub `/` | 60 (52 / 62 / 60): FCP 5.5 s, LCP 6.0 s, 793 KB, 29 requests | 93 (93 / 93 / 93): FCP 2.0 s, LCP 2.8 s, 222 KB, 22 requests |
| Standalone `/` | 85 (85 / 84 / 86): FCP 3.0 s, LCP 3.2 s, 354 KB | 95 (95 / 95 / 95): FCP 2.0 s, LCP 2.6 s, 230 KB |
| Standalone `/runestone` | 68 (68 / 68 / 67): FCP 4.0 s, LCP 5.4 s, 688 KB | 74 (74 / 74 / 76): FCP 3.0 s, LCP 4.9 s, 524 KB |

Layout shift was 0 in every run, before and after. Accessibility went from 94 (hub) and 95 (standalone) to 100: no contrast or heading-order failure in any of the seven themes on either home page. Runestone's LCP is its editor: CodeMirror is that page's own content, so it is not in the first load and stays where it is.

### PLAN-41's numbers

Same method, Lighthouse 13.5.0, both builds served by the web host (the standalone one in its `--standalone` mode). The before is PLAN-40's build, measured again the same day:

| Page | Before | After |
|---|---|---|
| Hub `/` | 91 (90 / 92 / 91): FCP 2.2 s, LCP 2.9 s, TBT 190 ms, 226 KB | 95 (95 / 94 / 95): FCP 1.9 s, LCP 2.7 s, TBT 50 ms, 222 KB |
| Standalone `/` | 94 (86 / 95 / 94): FCP 2.1 s, LCP 2.6 s, TBT 50 ms, 217 KB | 96 (94 / 96 / 97): FCP 1.9 s, LCP 2.4 s, TBT 20 ms, 212 KB |
| Standalone `/runestone` | 78 (78 / 78 / 79): FCP 2.8 s, LCP 4.4 s, TBT 160 ms, 470 KB | 80 (80 / 80 / 79): FCP 2.8 s, LCP 4.3 s, TBT 120 ms, 466 KB |

The audits the owner's report flagged, on the standalone `/`: unused CSS and render-blocking requests went from failing (14 KiB unused; the stylesheet blocking for 300 ms) to passing; unused JavaScript from 40 to 29 KiB; the longest request chain from 325 to 95 ms (the hub's from 221 to 57 ms, Runestone's from 510 to 61 ms). The first load went from 125.8 to 108.7 KB gzipped (the standalone build's from 126.3 to 108.8), its CSS from 17.2 to 9.1. Layout shift stayed 0 in every run.

The relics are fetched once the browser is idle, not during the first render: started during it, their chunk landed inside Lighthouse's simulated page load and moved the standalone LCP from 2.6 to 2.8 s.

### Before the v2.3.0 release

Lighthouse 13.5.0 (Chrome 158), mobile preset, headless, median of three, on this repository's Linux dev container, both builds served by the web host (the standalone one in its `--standalone` mode). v2.2.0 was built from `main` beside `develop` and the two were measured in alternation, so the comparison holds on this machine only:

| Page | v2.2.0 | `develop` (v2.3.0) |
|---|---|---|
| Hub `/` | 93 (93 / 94 / 93): FCP 1.9 s, LCP 2.9 s, TBT 69 ms, 222 KB | 94 (86 / 94 / 94): FCP 2.0 s, LCP 2.7 s, TBT 135 ms, 240 KB |
| Hub `/runestone` | 80 (81 / 80 / 79): FCP 2.6 s, LCP 4.3 s, TBT 129 ms, 465 KB | 76 (76 / 76 / 77): FCP 2.8 s, LCP 4.5 s, TBT 189 ms, 496 KB |
| Standalone `/` | 95 (96 / 95 / 95): FCP 2.0 s, LCP 2.5 s, TBT 65 ms, 212 KB | 94 (93 / 94 / 94): FCP 2.1 s, LCP 2.8 s, TBT 48 ms, 231 KB |
| Standalone `/runestone` | 79 (79 / 79 / 79): FCP 2.7 s, LCP 4.4 s, TBT 136 ms, 466 KB | 78 (78 / 73 / 78): FCP 2.8 s, LCP 4.7 s, TBT 125 ms, 497 KB |

Layout shift was 0, and accessibility and best practices 100, in every run of both. The home pages are unchanged within noise (the hub's blocking time spans 98–255 ms against 56–138 ms). Runestone is the one page that moved, consistently: about 30 KB more, in three near-equal parts, per-tab drafts (PLAN-43: the drafts protocol, coordinator and notices), the Yule season's decorations, and JSON Lines (PLAN-44: the JSONL core, its editor mode and the Record Navigator). The first load grew from 108.7 to 113.1 KB gzipped (standalone 108.8 to 113.7) with the drafts tab session and the decoration slots, none of it JSONL; the standalone home page's LCP, 0.3 s later in every run, follows the season's chunk.

# Decision Log

The decisions that still shape Bifrost, one line each: what was decided, and why. The code is the source of truth for *how*; this file says *why*, so nobody reverses a deliberate choice by accident. A superseded decision is replaced, not kept beside its successor. The full history (every session, every superseded row) is in git: `git log -p -- .agents/memory/decisions.md`.

Add a line only for a decision a future change could plausibly undo without knowing it: an architecture or product rule, a trade-off, an owner's call. Not for implementation detail the code already shows.

## Architecture

- **2026-07-12** — Vertical-slice modules; modules talk only through the core event bus; a `DEPLOY_PROFILE` manifest (`local`/`cloud`) decides what loads. *Why:* features stay removable and the cloud profile can drop LAN-only modules.
- **2026-07-12** — SQLite (better-sqlite3 + Drizzle, WAL) behind repository interfaces. *Why:* embedded and restart-safe now; a Postgres swap for cloud stays mechanical.
- **2026-07-12** — SSE, not WebSockets, for live updates. *Why:* one-way notifications, browser auto-reconnect, far less lifecycle code.
- **2026-07-12** — Docker is not the run mode on macOS; PM2/launchd run it natively. Only the web host may run in Docker on a Mac, with a native mDNS advertiser (PLAN-39, owner). *Why:* mDNS, FSEvents and Finder break inside Docker's VM.
- **2026-07-15** — Auth is a core service (`app.requireAdmin`), not part of the heimdall module. *Why:* other modules' admin routes need the same guard.
- **2026-08-04** — The Pensieve is a client-side `Promise.allSettled` fan-out over each kind's own list API, never a server aggregate. *Why:* no cross-module server code; one failed kind does not blank the page.
- **2026-10-04** — Two client builds from one source: the hub, and a standalone site that cannot reach a server by construction (`__HUB__` branches, `hubOnly` stubs, `check-standalone`). *Why:* the public site must never depend on a hub.
- **2026-10-04** — Themes are client code (`client/src/assets/themes/`); the server theme API is gone. *Why:* both builds need them, and there is nothing to store.
- **2026-10-08** — Two processes, one address (PLAN-36): a web host on `PORT` serves the client and proxies to the API on loopback `API_PORT`. *Why:* the API can restart while the page and `bifrost.local` stay up.
- **2026-10-08** — PLAN-36 proxy: `@fastify/http-proxy` (reply-from over undici), chosen by a spike (SSE, 1 GB upload, ranges, zip, Brotli, client abort); pool unbounded, timeouts off. *Why:* each passed unchanged; reply-from's 128-connection default hung the 129th event stream.
- **2026-10-09** — A run's shape (`BIFROST_RUN`, `MDNS_ADVERTISER`, `OTEL_ENABLED`) comes from the launcher, never `.env`. *Why:* one `.env` serves every way of running it.
- **2026-11-21** — Seasonal decorations are plug-in seasons (`client/src/seasons/<name>/`, one line in `app/season.ts`), never shell or theme code. *Why:* a season is removed by deleting a folder.

## API

- **2026-07-14** — Download ids are the `sha256` of the path under `downloads/`, base64url (16 chars), derived independently by file-transfer and previews. *Why:* two modules agree on an id without talking.
- **2026-07-19** — Raw document endpoints (`/<kind>/api/v1/:slug`) serve the stored text with CORS `*` (owner). *Why:* a saved document is a stable data URL any tool can fetch.
- **2026-07-26** — A taken Portkey slug is a plain `409`; the client suggests a free variant, the server never renames one (owner). *Why:* a memorable slug is the point.
- **2026-07-26** — `server/src/core/reserved-roots.ts` is the one list of top-level path roots; every new root is added there. *Why:* a Portkey slug must never shadow a real page.
- **2026-09-30** — List endpoints gain an opt-in `paged=true` envelope; the legacy bare arrays stay byte-identical. *Why:* the installed CLI and old clients keep working.
- **2026-10-04** — Every route ships response schemas proven by a byte-identical contract guard, and `server/openapi.json` is committed. *Why:* a schema rewrites bytes; documentation must never lie about them.
- **2026-10-04** — Versioning by path: everything under `/api/v1/…`; old unversioned paths are rewritten to v1 before routing (one route, one rate-limit bucket), spiked. *Why:* an alias route per path would split buckets and guards.
- **2026-10-04** — v1 only grows; a breaking change is `/api/v2/<module>/…` for that module alone. *Why:* clients on the LAN update at different times.
- **2026-10-04** — API docs (Swagger UI) live on the API server's loopback port only, invisible to the client by construction, with no configuration. *Why:* nothing to secure or forget on the LAN.
- **2026-10-09** — The CLI probes `/api/v1/health` once per run and falls back to unversioned paths on a 404. *Why:* an installed CLI can be newer than its hub.
- **2026-11-27** — A folder zip stats its files one at a time (`statConcurrency: 1`). *Why:* the API promises code-point entry order, and archiver's concurrent stats queued entries in completion order.

## Security and storage

- **2026-07-12** — Uploads stream to tmp and are published by atomic link/rename; filenames sanitized; an extension blocklist. *Why:* no half-written file is ever visible; nothing executable is served.
- **2026-07-14** — `.html`, `.js` and `.svg` are served as `text/plain` from uploads and downloads. *Why:* never execute user content same-origin.
- **2026-07-15** — The Heimdall login throttle is in memory, per IP (5 failures per 15 minutes, a growing delay), not `@fastify/rate-limit`. *Why:* the PIN is the gate; this is DoS insurance, and a restart clearing it is fine.
- **2026-07-21** — Heimdall asks for the PIN on every opening of the modal; the entry gesture is not a security boundary. *Why:* shared household devices.
- **2026-07-22** — Portkey is local-only for good, its targets are http(s) only, and its redirects are always `302`. *Why:* a public go-links service is an open redirect; a cached `301` would pin a moved target.
- **2026-07-24** — Loki runs code in a fresh module Web Worker per run, killed with `terminate()` by the watchdog or Stop; execution and the runner's `fetch` are Heimdall switches. *Why:* no DOM, storage or cookies, and a `while(true)` stays killable.
- **2026-07-25** — Accio stores any scheme as a link except those that execute or embed in the page (`javascript:`, `data:`, `vbscript:`, `blob:`, `filesystem:`). *Why:* a stored row renders as an href, and an href must never be a script.
- **2026-07-30** — Staged uploads are readable (preview, rename, publish): `UPLOAD_EXT_BLOCKLIST` is load-bearing (PLAN-17b). *Why:* the sender previews before publishing.
- **2026-09-24** — `DEPLOY_PROFILE`, `STORAGE_ROOT`, `PORT` and `HEIMDALL_PIN` are required, no defaults. *Why:* a silent default once pointed storage at the wrong place.
- **2026-09-24** — Restore validates every archive entry (no symlinks, absolute paths or `..`) before extracting anything. *Why:* a crafted backup must not write outside `storage/`.

## Client

- **2026-07-13** — Self-hosted fonts (Space Grotesk, Inter, JetBrains Mono); no font CDNs. *Why:* LAN-only, offline, private.
- **2026-07-16** — Lore names (Hermes, Wardens, Pensieve, Nótt, Sigil) are frontend-only: server module ids, API paths, events and tables keep plain names, and old routes redirect. New toolbox tools get plain titles (owner). *Why:* the plumbing stays readable, and a tool is found by what it does.
- **2026-07-21** — Navigation is three category hubs (Midgard, Ollivanders, Diagon Alley); a tool is a card on its hub, not a tab (owner). *Why:* seven flat tabs were truncated on a phone's bottom bar.
- **2026-07-24** — Card colours follow position via the 10-slot palette (`cardToneClass(index + 1)`), never hand-picked. Exceptions by design: Accio's tile colour comes from a hostname hash (a site keeps its colour), and the Pensieve badge from the document kind. *Why:* reordering recolours consistently.
- **2026-07-20** — Diffing runs only on the Compare button, in both Variant modes; JSON and text are separate workspaces. *Why:* owner's model: an edit drops the results.
- **2026-07-25** — Nótt (the screensaver) is dismissed only by a click or a keystroke; moving the mouse keeps it up (owner). *Why:* it is a sky you part with the cursor, not an overlay in the way.
- **2026-08-02** — The toolbox's tools expand in place on Diagon Alley; open state lives in the URL. *Why:* Back closes the panel and a tool is linkable.
- **2026-08-04** — `renderMarkdown` is pure and synchronous; Mermaid is a separate async pass, treated as untrusted (`securityLevel: 'strict'`, extended `secure` keys). *Why:* one renderer for every surface, and DOMPurify keeps `<style>` in SVG.
- **2026-08-10** — Cross-tool hand-offs travel as one-shot `sessionStorage` seeds (`core/*Seed.ts`). *Why:* an unsaved document has no URL to carry it.
- **2026-08-26** — Offline mode warms chunks in an open tab; no Service Worker. Its switch starts off on every load, warms only on a click, and shows on Ollivanders and Diagon Alley only (owner). *Why:* Service Workers need a secure context; the hub is plain http.
- **2026-08-27** — A cold route with no bridge gets `core/ui/RouteBoundary`, not the app-wide crash card; every route loader has an 8 s `withChunkTimeout`. *Why:* a vanished host hangs a fetch instead of refusing it.
- **2026-10-04** — Standalone Heimdall: device-local settings through `SettingsStore`, no PIN. *Why:* nothing to protect without a hub.
- **2026-10-25** — Only the standalone site is search-engine optimised (`client/seoBuild.ts`, standalone build only); the hub is not (owner). *Why:* the public site is meant to be found; the hub is a private LAN app.
- **2026-10-26** — Accent-coloured text uses a derived `--accent-text` that reaches 4.5:1 on every backdrop; `--accent` is for fills. *Why:* contrast without changing a theme's look.
- **2026-10-27** — Every client-side file save goes through `core/saveBlob.ts` (`saveBlob` for bytes, `saveText` for text, `fileNameFor` for a title's file name) (owner). *Why:* one implementation, not seven copies.
- **2026-12-09** — Each Ollivanders editor downloads its own text from one **Download** button in the page head, beside Save to Pensieve: Runestone, Edda, Groot and Atlas under the title, Loki under the script's own name (its first function or class, else its first top-level variable, else a relic title, as a fresh document gets elsewhere; `core/js/name.ts`), disabled, not hidden, in Regex mode, so the mode toggle beside it never moves. It is off while the editor is blank by the live text. The toolbar's Export (Edda's `.md`) moved there rather than staying as a second button; Edda's `.html` and `.pdf` stay in the toolbar. *Why:* owner; on the standalone site a download is the only way to keep work, and one action gets one control.
- **2026-12-09** — Every download is named in camelCase: `fileNameFor` runs a title through `core/textCase`, the word split the toolbox's Case tool uses, so `Runed Draupnir` saves as `runedDraupnir.json` (Variant: `beforeTxtToAfterTxt.patch`). The Pensieve keeps the title as typed; only the file name changes. *Why:* owner; spaces in a file name looked unprofessional.
- **2026-10-29** — Page styles load with their page; the shell stylesheet is inlined; a first-load JS and CSS budget fails the build. *Why:* first paint is a download problem (PLAN-40/41).
- **2026-11-21** — Yule is the built-in default theme for every first visit. *Why:* owner.
- **2026-11-21** — Short looping decorations are Web Animations with literal keyframes; long-running motion uses `transform` only, never a CSS `filter`. *Why:* measured: CSS iterations woke React's listener (0.9 s of every 3 s); software compositors re-apply filters every frame.
- **2026-11-22** — Relic collections are stored as the ones switched off (`bifrost.relics.off`). *Why:* a new collection shows on devices that saved a choice.
- **2026-11-27** — Heimdall's Uploads section previews a staged file by opening the existing `/upload/:name/preview` route in a new tab; Move and Delete call the files API. *Why:* the sniffed preview surface is reused without Heimdall importing another feature.
- **2026-11-28** — GitHub is called from the browser, anonymously, never through the hub, and only on a click: no token, no private repositories (PLAN-45, 46; owner). *Why:* a hub-side fetch would be an SSRF surface and cannot exist on the standalone site, and the anonymous limit is 60 requests an hour per IP, shared by everyone on a network. No CSP exists today; a future one needs `connect-src https://api.github.com https://gist.githubusercontent.com` (the second for a truncated Gist file, fetched only from that exact host over https).
- **2026-12-11** — From URL has no Heimdall off switch (PLAN-45, owner). *Why:* the request is a visible click, the standalone site has no Heimdall to hold the setting, and a setting all four editors must respect is more surface than the risk.
- **2026-12-11** — The From URL dialog makes no caching claim; the remaining-budget line is the only mitigation. *Why:* the PLAN-45 spike saw an anonymous conditional request answered `304` still spend one of the 60 (45 → 44), contrary to GitHub's documentation.
- **2026-12-11** — `client/src/core/github/editors.ts` is the one table of what each of the four editors opens (extensions, label, path); the drop checks, From URL and its messages read it, and Runestone's comes from `FORMAT_FILE`. *Why:* the drop test, the dialog's hint and "Open it in Groot" must not drift apart.
- **2026-12-11** — The shared GitHub client (`core/github/request.ts`, which PLAN-46 reuses) went beyond the plan's contract: `fetchGistRaw` (https and the Gist raw host only), `GITHUB_MESSAGES`, a no-stream fallback that reads `arrayBuffer()` (bytes for a `File`, not `text()`), and `Uint8Array<ArrayBuffer>` bytes; `import.ts` added `ImportRules.editor`, the pick's `gistUrl`, an `href` and the answer's `rate` on `ImportRefusal`, and an abort signal throughout. `Button` now passes a `ref` through. *Why:* each was needed to keep the dialog's messages, budget line and focus return right; PLAN-46 should build on these, not the plan text.
- **2026-12-11** — The From URL ref walk tries every reading of a slashed ref until one answers other than `404`, even after GitHub's plain "Not Found" (PLAN-45). *Why:* a tag `release` and a branch `release/1.90` can both exist, so stopping early would miss the file; a typo costs at most three requests.
- **2026-12-11** — From URL's limits (the 15 s timeout, the 8 MB cap on README and Gist JSON, the 2000-character link) are code constants, not `.env` (PLAN-45). *Why:* they protect the visitor's browser, the standalone build has no server `.env` to read, and the file itself is still held to the editor's build-constant cap.
- **2026-11-28** — The Boilerplate tool (PLAN-47) bundles a snapshot of GitHub's `.gitignore` and licence data and never contacts GitHub; the data is JSON with every `/` escaped, so `check-standalone` stays strict (owner). *Why:* it works offline with no rate limit and the standalone site's "runs in your browser" stays true; two templates contain `/api/`, which that guard rejects by design.
- **2026-12-12** — Edda's GitHub preview (PLAN-46) renders on a click only, in GitHub's comment style (`POST /markdown`, `mode: "gfm"`), refused unsent when the JSON request body passes 400 KB; its HTML gets a stricter sanitizer than `renderMarkdown`'s, and GitHub's vendored stylesheet is the one place literal colours are allowed (owner). *Why:* the text leaves the browser and the limit is shared. The spike found README style (`markdown`, and the raw endpoint, which renders the same) leaves task lists and callouts unrendered, and the owner chose the mode that renders them over the one that joins lines as a `.md` file does. A 409,600-byte text sent as JSON was refused while a 409,601-byte body passed, so the body is what is measured. Markup from a network must carry no SVG or `<style>`; the pane exists to show GitHub's look.
- **2026-12-12** — GitHub's strict URL rule (`http(s):`, `mailto:`, `#` only) is a pass over the URL attributes after DOMPurify, not its `ALLOWED_URI_REGEXP` (PLAN-46 deviation). *Why:* DOMPurify tests that pattern against every attribute it does not know to be URL-free, so a strict one also stripped a table cell's `align`, a link's `rel` and the task boxes' `type="checkbox"`.
- **2026-12-12** — Bifrost's callouts follow GitHub's rule as its API answered, recorded in `core/markdown/__fixtures__/github/`: top-level only, the marker alone on the first line and something after it; no icon. *Why:* two renderers draw callouts and the recording keeps them agreeing; a change to the rule re-records the fixtures rather than guessing.

## Editors and documents

- **2026-07-19** — Runestone ids are 6-char base36 and double as the key; slugs are `<kebab>-<id>` and a stale slug 301s. *Why:* rename freely without breaking links.
- **2026-08-02** — Groot parses YAML only in the client; the server stores text. Same for Atlas and XML (no plist library). *Why:* one parser, no server attack surface.
- **2026-08-27** — Atlas's plist table edits the source surgically (value edits replace a text span). *Why:* untouched bytes stay untouched.
- **2026-09-05** — Brotli runs server-side through Node's `zlib`, with an output cap that destroys the pipeline. *Why:* browsers' `CompressionStream` has no Brotli; a bomb must not fill memory.
- **2026-09-05** — Variant's JSON Patch export is replayed against both documents before it is offered. *Why:* never hand out a patch that does not reproduce the compare.
- **2026-11-21** — JSONC is an opt-in format per Runestone document (comments and trailing commas only); strict JSON stays the default. JSON and JSONC are one kind with a format column. *Why:* JSONC is an editor mode, not JSON5.
- **2026-11-23** — JSONC transforms are comment-safe or refused: the key sort re-renders from source slices and checks its own output. *Why:* never drop a comment silently.
- **2026-11-24** — JSONL (PLAN-44) is a third Runestone format: any strict JSON value per line, blank lines invalid. *Why:* the standard allows any value; skipping blanks would shift line numbers.
- **2026-11-28** — JSONL needs no migration: SQLite stores Drizzle's text enum with no CHECK constraint, and drizzle-kit found no change (the plan expected one). *Why:* an empty migration adds a journal entry and nothing else; `migrations.test.ts` proves upgraded and fresh tables match.
- **2026-11-28** — JSONL's editor mode is a local `StreamLanguage` line tokenizer; lint is `core/json`'s per-line check, and a bracket match on another line is drawn as unmatched. *Why:* the PLAN-44 spike (`jsonl-mode.test.ts`): lang-json and lang-jsonc have one root, error-recover every record after the first and fold an unclosed record's next lines into it; no second JSON parser.
- **2026-11-28** — A `.jsonl` import is read from its bytes: bytes that are not UTF-8, or a CR not followed by LF, refuse the import; a BOM is kept and reported. On a line, an encoding problem (bare CR, BOM, unpaired surrogate) is reported before a syntax error. *Why:* `File.text()` hides the first two and CodeMirror turns a bare CR into a line break, which would move record boundaries silently.
- **2026-11-28** — Content detection (Brotli's hand-off) offers JSONL only for two or more strict records with an object or array among them, after JSON and JSONC, before YAML. *Why:* one record is also one JSON value, and a column of scalars is nothing to open.
- **2026-11-28** — Variant compares JSON and JSONC only: its picker lists a JSONL runestone, disabled, with the reason. *Why:* JSONL compare is out of PLAN-44; hiding the row would look like a lost document.
- **2026-11-28** — A `.json` file that fails strict parsing but passes as JSONC opens in Runestone as JSONC, from the picker, a drop or a URL alike (PLAN-45; owner). *Why:* a `tsconfig.json` is JSONC in practice and opened red, and one rule keeps the three entry paths the same. A valid strict `.json` is never promoted.

## Drafts (PLAN-43)

- **2026-11-26** — Drafts are kept per tab, editor and workspace in `localStorage`; a tab restores its own silently, another tab's is only offered and taken once. *Why:* two tabs on one editor overwrote each other.
- **2026-11-26** — "Known closed" = departure marker at `pagehide` + IndexedDB-registered lifetime not reclaimed + a grace (10 s offer, 10 min prune); owner accepted the gap that a tab returning after the grace may find its draft moved or pruned. *Why:* the spike found no signal that tells a close from a reload.
- **2026-11-26** — Pruning and offers: newest draft wins (owner), decided per editor and workspace (scratch, each saved document, Variant's workbench). *Why:* the next visit should offer what was last left there; a scratch draft must never cost a document's unsaved edits.
- **2026-11-26** — The cross-tab lock is an IndexedDB read/write transaction; everything that must agree across tabs lives in IndexedDB. *Why:* `navigator.locks` needs a secure context, and `localStorage` reads can be stale under a lock.
- **2026-11-26** — A duplicated tab yields its copied id (`BroadcastChannel` handshake); a leaving page stops answering at `pagehide`. *Why:* a copy must not share drafts; a reload must keep its own.
- **2026-11-26** — A saved document's draft carries a hash of the server copy; a mismatch asks Keep local / Use server, and Save is off until one is picked. *Why:* never overwrite either version silently.
- **2026-11-27** — A restore never overwrites this tab's own work: a draft of its own, or a buffer that changed on screen while the restore ran (it then stands down, and the offered draft stays where it was); no step removes a copy of a draft unless another copy is known to exist, and a source goes only after the transaction marking it done commits (a second copy beats none); one that lands after the page moved to another workspace waits in its own; a dismissed offer is not offered again (any tab) while its source stays closed, and the draft stays put. *Why:* code review of #122 and Codex on #122; "dismiss keeps" without an offer on every load.
- **2026-11-27** — No multi-tab browser journeys for drafts (owner); unit tests are the coverage. *Why:* they failed in CI's WebKit one engine quirk at a time.

## Testing and CI

- **2026-10-04** — An `e2e/` workspace: browser journeys (Chromium desktop + mobile, standalone; WebKit by hand), the installed CLI, a black-box API suite with fuzzing and a security sweep. It imports no product source. *Why:* test what ships.
- **2026-10-04** — Playwright is for UI journeys only; CLI and API suites run under Vitest. *Why:* owner.
- **2026-10-04** — Load testing is on demand (`./bifrost test load`), never a CI gate. *Why:* results depend on the machine.
- **2026-10-05** — A journey failure is a client break, not a flake: zero retries; an out-of-scope bug is pinned with `test.fail`. *Why:* retries hide real bugs.
- **2026-10-07** — The editor helper types with the input each engine proved reliable (`fill()` on WebKit, keyboard on Chromium). *Why:* measured flakiness per engine.
- **2026-10-27** — CI's browser shards run in Microsoft's Playwright image; nothing installs from apt. *Why:* a slow mirror held shards for 17–32 minutes.
- **2026-11-24** — Journeys run with the season's snowfall off; the season journey opts back in. *Why:* WebKit without a GPU (CI's, until 2026-11-27; a by-hand run in a container) starved for animation frames.
- **2026-11-27** — The e2e harness retries a server start on new ports after `EADDRINUSE` (API or web host), and counts a start as up only once its own processes log listening on its ports. *Why:* four workers race for free ports, and a stranger's health answer is not this start's server.
- **2026-11-27** — The cross-tab drafts protocol and sweep scheduling are checked by seeded random-schedule simulations of their invariants (no draft lost, none restored twice, own work never overwritten), each planted-back bug from #122's review shown to fail them; a failing seed replays with `SEEDS=<n>`. *Why:* every bug that review found was an interleaving no hand-written scenario had covered.
- **2026-11-27** — Playwright runs four workers in CI and two locally. *Why:* CI's shards are sized at four; four on a busy developer machine pushed Edda/Groot journeys past the 8 s route-chunk timeout.
- **2026-11-27** — Three failing tests removed at the owner's call, their coverage dropped: the downloads watcher's new-folder rescan case, the CLI's Portkey/Go lifecycle case and its push/pull terminal-vs-pipe case. *Why:* owner chose removal over investigation.
- **2026-11-27** — WebKit journeys are not run in CI; `./bifrost test e2e webkit` runs them by hand before a release, beside a real iPhone or iPad (owner). Chromium mobile uses an iPhone 14's 390×664. *Why:* CI's GPU-less WebKit failed journeys for reasons a real iPhone does not have; the iPhone size keeps phone layout on every PR.
- **2026-11-27** — CI skips every build and test job when a change is documentation only, and splits unit tests over two machines, the Chromium journeys over four shards and the Docker images over three jobs (owner). `scripts/ci-changes.sh` decides: Markdown is docs except under `client/src/`, `cli/man/` and `CHANGELOG.md` (all used by the build or the server); a rename counts its old path; only an explicit `code=false` skips a job, so a failed or empty check runs everything. *Why:* no CI minutes for Markdown, never a green run that tested nothing; the slowest job drops from about 4 minutes to 2–3.
- **2026-11-28** — What a JSONL document may hold is one table, `client/src/core/json/jsonl.cases.json`, run by the client's and the server's tests. *Why:* the editor must never offer a save the hub refuses, and the two validators are separate code.

## Operations and process

- **2026-07-12** — Logs: pino JSON files with rotation; Grafana/Loki/Tempo optional. `LOG_LEVEL` defaults to `trace`; no in-app log viewer. *Why:* the file is an archive; filter in Grafana.
- **2026-07-29** — Metrics: a snapshot log line per interval is the system of record; Prometheus and OTel traces are accelerators, OTel off by default. *Why:* works with nothing else running.
- **2026-09-24** — Scheduled backups run from a launchd agent into a cloud-synced folder. *Why:* off-machine copies without a server.
- **2026-10-09** — `npm audit` must report 0 at every severity; a finding is fixed before other work. *Why:* owner.
- **2026-10-09** — Every repo task runs through `./bifrost`; root npm scripts are kept minimal. *Why:* one discoverable entry point.
- **2026-10-24** — Node floor 22 (`>=22.23.4`). *Why:* CVE-2026-111497 (brotli decoder).
- **2026-07-12** — ESLint stays on 9 and TypeScript on 5.9. *Why:* typescript-eslint 8 targets them.
- **2026-10-28** — No `Co-authored-by` in ordinary commits; merge messages credit multiple authors and reviewers (`Reviewed-by`). *Why:* owner.
- **2026-12-05** — Dependabot opens security-update PRs into `main` (version updates off): `fix:` for a runtime dependency, so merging cuts a patch release, `chore:` for a dev-only one. *Why:* owner; the daily audit kept going red on advisories published after a clean release (dompurify a day after `v2.3.1`), and an automatic PR starts the fix the moment one lands.
- **2026-11-29** — The standalone site ships as a GHCR image built when a Release is published (`publish-image.yml`, `linux/amd64`, smoke-tested before the push); it is the only image published, and its settings are build arguments, so the server takes no env. The image pushed is the one smoke-tested (never rebuilt), and `latest`/`X.Y` are decided just before the push from the released tags, so they only move forward. *Why:* owner, whose server pulls instead of building. A published Release exists only after the bump, tag and Release succeeded, and the job's own `GITHUB_TOKEN` pushes, so there is no registry secret. It starts only because `release.yml` creates the Release with `RELEASE_TOKEN`: one made with `GITHUB_TOKEN` starts nothing.
- **2026-11-29** — `scripts/deploy-standalone.sh` replaces the container by stopping and renaming the old one, and starts that same container again if the new one does not answer in 30 s, if the run is cut short, or (next run) after it was killed; it looks names up with `docker container inspect` (a bare `docker inspect` also finds an image of that name) and prunes only images it pulled; the site listens on `127.0.0.1:8003`. CI publishes the image and never deploys it: no ssh, no server credentials in GitHub; the owner runs the script on the VPS. *Why:* owner. Rolling back to the old *image* would start it on the new port, leaving nginx's upstream dead after a first deploy from a hand-run container on 8002.
- **2026-11-27** — The `.agents/` files are guidance, not a record: progress is one line per plan, decisions are the ones in force, plans are deleted once merged. *Why:* owner; they cost tokens every session and the code is the source of truth.

## Dependency overrides

Each root `overrides` entry in `package.json` and why. Drop a line when its override goes.

- **2026-07-25** — `brace-expansion ^5`: eslint 9's `minimatch@3` pulls a DoS-vulnerable version; the API is one unchanged function. Chosen over the eslint 10 major.
- **2026-08-23** — `@esbuild-kit/core-utils → esbuild >=0.25.0`: drizzle-kit's pinned esbuild; scoped to that one path.
- **2026-10-08** — `shell-quote ^1.12.0` (concurrently pins 1.9.0 exactly); `autocannon → hyperid ^4` (hyperid 3 needs a vulnerable uuid; 4 drops it with the same API); `mermaid → katex ^0.19` (mermaid only calls `renderToString`).
- **2026-10-08** — `micromatch` is the in-repo shim `tools/micromatch-shim/`, wired as a root devDependency plus `"micromatch": "$micromatch"`. *Why:* eslint-plugin-boundaries pins micromatch 4.0.8, and the shim is its three functions copied on picomatch, never reaching `braces`; a `file:` path directly in `overrides` does not resolve.
- **2026-10-09** — `handlebars ^4.7.10`: three critical JavaScript-injection advisories in ≤ 4.7.9.
- **2026-11-02** — `glob ^14.0.3` and `minimatch ^11.0.4`: advisories with no backport, reaching us through eslint 9, typescript-eslint, archiver, @fastify/static and gaxios; every consumer's calls still work on the patched majors.

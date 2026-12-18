# Progress

Where Bifrost stands. The code is the source of truth; this file is a map. Update it when a plan changes status, a release ships, or an owner check opens or closes, with a line, not a session log: commits and PRs hold the detail.

## Now

- **Latest release:** `v2.3.4` (2026-12-17).
- **Last plan:** PLAN-47, the Boilerplate tool: `.gitignore` and licence files from a bundled snapshot of GitHub's data (#149).
- **Next:** no numbered plan is drafted. PLAN-99's backlog rows become numbered plans when scheduled.

## Plans

| Plan | What | Status | PR |
| --- | --- | --- | --- |
| 00 | Foundation: tech setup, no feature code | done | direct to `main` |
| 01 | UI/UX foundation: fonts, design system, static pages | done | #2 |
| 02 | File transfer: upload, download, live folder watch | done | #3 |
| 03 | Previews and QR tool | done | #4 |
| 04 | Theming engine (JSON themes) | done | #5 |
| 05 | Heimdall admin panel | done | #6 |
| 06 | Clipboard sync, device presence, audit log | done | #7 |
| 07 | Runestone: JSON editor and library | done | #14, #15 |
| 08 | Variant: JSON and text diff | done | #17 |
| 09 | Ops: PM2, backups, Docker, Grafana stack | done | #19 |
| 10 | Heimdall as a modal | done | #20 |
| 11 | Edda: markdown editor and library | done | #29 |
| 12 | Loki: JS transforms, regex, sandboxed execution | done | #30 |
| 13 | Accio: read-later shelf | done | #35 |
| 14 | Nimbus: LAN speed test | done | #36 |
| 15 | Portkey: LAN go-links | done | #38 |
| 16 | Observability: logging, metrics, traces | done | #42, #43 |
| 17 | Send/Receive and notifications | done | #44, #45 |
| 18 | Toolbox: Diagon Alley tools expand in place | done | #48, #49 |
| 19 | Groot: YAML editor and library | done | #52 |
| 20 | Edda: Mermaid diagrams and PDF export | done | #53 |
| 21 | Pensieve: one library over every document kind | done | #50 |
| 22 | Offline mode (warm-load) | done | #55 |
| 23 | Atlas: XML and plist editor | done | #56 |
| 24 | Download folders: upload into, browse, zip | done | #58 |
| 25 | Brotli compress and decompress | done | #60 |
| 26 | Variant: JSON Patch and unified diff export | done | #61 |
| 27 | Bifrost CLI | done | #62 |
| 28 | Saga: markdown slideshow | done | #65 |
| 29 | Saga: PDF slides | done | #67 |
| 30 | Guide panel | done | #69 |
| 31 | Pagination | done | #80 |
| 32 | API schemas and contract tests, e2e safety net | done | #81–#84 |
| 33 | Black-box API testing | done | #85 |
| 34 | Load, stress and soak testing (on demand) | done | #86 |
| 35 | Hub and standalone client builds | done | #87 |
| 36 | Separate ports: web host and API server | done | #88 |
| 37 | API versioning (`/api/v1`) | done | #90, #91 |
| 38 | API docs (Swagger UI on the API server) | done | #92 |
| 39 | Docker per process | done | #89 |
| 40 | Load performance | done | #108 |
| 41 | First-load CSS | done | #113 |
| 42 | Runestone JSONC | done | #119 |
| 43 | Per-tab editor drafts | done | #122 |
| 44 | Runestone JSONL | done | #127 |
| 45 | GitHub import: a From URL action in four editors | done | #139 |
| 46 | Edda GitHub preview and callouts | done | #140 |
| 47 | Boilerplate: `.gitignore` and licence tool | done | #149 |
| 99 | Future backlog | reference | |

Outside any plan: the Halloween world (#110) and the Yule world (#118), which is the default theme now; Heimdall's staged-upload actions (#123) and downloads management (#126); CI without WebKit, skipping docs-only changes (#125); the standalone site's GHCR image and deploy script (`publish-image.yml`); a Download beside Save to Pensieve on every Ollivanders editor, Loki's named after the script (#138); drafts that survive a discarded tab, offered to a new tab at once (#141).

## Open owner checks

Things only the owner can check, from merged work. Remove a line once it is checked.

- The built app on a real iPhone and iPad, including Yule's look.
- On the Mac: the load runs (PLAN-34); each run mode under PM2 and launchd, the upgrade from the single process, `dns-sd`, an iPhone with the API stopped (PLAN-36); the Docker web host combination (PLAN-39); the API docs locally and over the SSH tunnel (PLAN-38).
- A Linux `docker compose up` (PLAN-36), and the standalone container behind the reverse proxy (PLAN-35).
- The standalone image: the first release after the workflow lands starts a `Publish image` run; set the package to Public; on the VPS run `scripts/deploy-standalone.sh` and point nginx at port 8003 (docs/standalone.md).
- The public site's Lighthouse numbers once deployed, noting Bot Fight Mode's state (PLAN-40, PLAN-41).
- Yule: a device that saved a Sky Relics choice before Yule shows Yule's relics; the hub's Heimdall default theme does not pin Halloween.
- PLAN-43: Chrome's and Safari's own Duplicate tab keep separate drafts; ⌘⇧T brings the draft back; Safari on iPhone unloading a background tab restores it without an offer; a device with a pre-update draft is offered it once.
- #141: closing a tab and opening the same editor in a new tab shows Restore at once; in Chrome, a tab with unsaved edits discarded by Memory Saver (or from `chrome://discards`), left while another tab works in the same editor, comes back with its draft; Safari on iPhone, the same for a tab it unloaded.
- #138: on an iPhone and iPad, each editor's Download saves its file on the standalone site (the object URL now outlives the click by 40 s for WebKit), and the editor heads wrap cleanly.
- PLAN-44: on an iPhone and iPad, a `.jsonl` picked from Files opens as JSONL (Safari may give it no type), the Record Navigator fits and its line entry brings up the number pad; `./bifrost test e2e webkit` before the release.
- PLAN-45: `./bifrost test e2e webkit`, and on an iPhone or iPad the From URL dialog (focus, Esc, the Gist chooser) and the wrapped editor toolbars. From both the built hub and the standalone site, on a network with its own budget, import a public `package.json`, a commented `tsconfig.json`, a README, and a Gist file over about 1 MB (it is truncated, so this confirms `gist.githubusercontent.com` answers CORS; if not, list such files as too large, one line in `import.ts`).

- PLAN-46: `./bifrost test e2e webkit`, and on an iPhone or iPad the preview's Bifrost | GitHub switch, a real **Render with GitHub** (Safari's preflight for the JSON request), the GitHub surface's layout in both pane modes, and its palette following a light and a dark theme.
- PLAN-47: `./bifrost test e2e webkit`; in Safari on a Mac and on an iPhone or iPad, the names Download gives the two files (Chromium saves `gitignore` and `LICENSE`; the pane assumes a browser may drop the dot), and the pane at phone width. A `.gitignore` and `LICENSE` from the tool used in a scratch repository: `git status` ignores what it should, and GitHub's own detector recognises the licence.

## Journey

- **July 2026: the hub.** Foundation and design system, then file transfer, previews, themes, Heimdall, clipboard sync and presence (`v1.0.0`, 07-16). Then the editors and LAN tools: Runestone, Variant, Edda, Loki, Accio, Nimbus and Portkey, plus ops and observability (`v1.1.0`–`v1.3.0`).
- **August–September: Ollivanders and the CLI.** The toolbox, the Pensieve, Groot, Atlas, Brotli, Mermaid and PDF export, offline mode, download folders, diff export, the `bifrost` CLI, Saga and the Guide panel (`v1.4.0`, 09-12). Then pagination.
- **October: an API you can trust, and two builds.** Response schemas and contract tests behind browser journeys, black-box API tests, load testing, a standalone public site with no server, a separate web host and API server, `/api/v1`, API docs and per-process Docker images (`v2.0.0`, 10-25). Then load performance (Lighthouse 60 → 93) and the Halloween world (`v2.1.0`, 10-29; `v2.1.1` an audit fix).
- **November: documents and drafts.** First-load CSS took the public site to Lighthouse 96 (`v2.2.0`, 11-21). Then the Yule world became the default; Runestone gained JSONC, then JSON Lines with a record navigator; editor drafts became per tab; Heimdall can manage staged uploads and downloads; the standalone site ships as a GHCR image on each release. CI dropped WebKit (run by hand before a release) and skips documentation-only changes. The `.agents/` files were cut from about 2 MB to what a session needs (owner, 11-27).
- **December: editors that reach out.** Every editor downloads its own file; From URL opens a public GitHub file in four editors (PLAN-45); Edda shows a document as GitHub's API renders it, on a click, and draws GitHub's callouts on every Markdown surface (PLAN-46); Diagon Alley's Boilerplate makes a `.gitignore` or a `LICENSE` from a bundled snapshot of GitHub's templates and licences (PLAN-47).

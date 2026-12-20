# Coding Rules

## Boundaries (build-failing, via eslint-plugin-boundaries)

- `core/` never imports from `modules/`. Modules never import from other modules — communicate via the core event bus only.
- Usecases import repository/service **interfaces**, never Drizzle, `fs`, chokidar, or fetch directly.
- Client `features/` mirror the same rule: no cross-feature imports; shared code goes in `client/src/core`.

## Two client builds (PLAN-35)

- **A new client feature declares itself in `client/src/core/features.ts`**, with its route roots and `needsHub`. Gate UI on `hasFeature(id)`, never on the server's capabilities. `needsHub: false` means it works with no Bifrost server at all, and the standalone build ships it.
- **Every client call to the server is hub-only.** Write it as `export const x: typeof hubX = __HUB__ ? hubX : hubOnly('x')` (or go through `apiGet`/`apiSend`, which already are), and a hub-only lazy page as an inline `__HUB__ ? page(() => import(…)) : BridgeClosedPage`. `./bifrost build --standalone` fails if a server path survives in the bundle.
- A server action that fails offers the sheet (`showBridgeClosed`), with `download` when there is a local copy to offer. A hand-off to a hub-only page uses `hubNavigate`.
- Settings a standalone visitor can change go through `core/settings/` (`SettingsStore`), with a rule per field in `rules.ts` and cases in `rules.cases.json` that the server's overlay test runs too.

## Routing (reserved roots)

- There is one list of the app's own top-level URL path roots: `server/src/core/reserved-roots.ts` (server prefixes + every client route root + `api`/`go`). **Whenever you add a new top-level route** — a server route outside `/api/`, or a first-segment client route in `App.tsx` (`/foo`, a new hub, a feature page) — **add its root to `RESERVED_ROOTS` in the same change**, and to the assertion list in `reserved-roots.test.ts`. Portkey go-link slugs are validated against this list, so a missing entry lets a user create `/go/<name>` that shadows a real page; the guard test only checks the roots it already knows, it cannot discover new ones for you.
- Nested/param routes under an already-reserved root (`/edda/preview/:slug`, `/runestone/:slug`) need no entry — only new **first segments** do.

## TypeScript

- `strict: true`, no `any` (use `unknown` + narrowing), no non-null `!` except in tests.
- All env access through the typed config object (zod-validated at boot). Direct `process.env` reads outside `core/config` are forbidden.
- Event names and payloads are typed in `core/bus/events.ts` — one source of truth.

## Errors & logging

- Fastify error handler maps domain errors → HTTP codes; never leak filesystem paths or stack traces to clients.
- Use the module's pino logger (`deps.log`, already bound to `{ source: 'server', module }`). Client code logs through `core/log.ts` (`log.warn` / `log.error` / `log.reportError`) — never bare `console.*`, in either workspace, outside `scripts/`.
- Log at boundaries: request start/end (Fastify built-in), usecase failures, watcher events, shutdown steps.
- **Every plan ships the critical logs for the code it adds** — a plan is not done until its failure paths are logged. Each new failure path gets a `warn`/`error`/`fatal` line **where it is handled**, carrying enough context to act on (`{ err, ...identifiers }`).
- **A deliberately silent `catch` carries a comment saying why silence is correct** — so the next audit doesn't re-litigate it and trace-level noise doesn't bury the real signal. Silence is correct when the "failure" is a designed fallback (`core/copy`'s clipboard path, `core/theme`'s cached tokens, `core/deviceId`'s private-mode id, `core/build-info`'s missing dev stamp) or ordinary validation control flow. It is *not* correct when the swallow hides a real failure whose only symptom is a number quietly reading low.
- `LOG_LEVEL` defaults to `trace` and the file is a pure archive: write everything, filter in Grafana. There is no in-app viewer and no runtime level switch — `.env` plus a restart is the control.

## Security defaults

- Sanitize every user-supplied filename: strip path separators, `..`, control chars. Store under the **sanitized name itself** — no timestamp prefix (PLAN-17b) — with `-1`, `-2`, … appended only on a real collision.
- Uploaded files: mode 0644, never executed. They **are** served since PLAN-17b (`uploads/` is a staging area the sender can preview, rename, delete and publish), so `UPLOAD_EXT_BLOCKLIST` is load-bearing, not belt-and-suspenders. This reverses the PLAN-02 "no read route" rule — see decisions.md (2026-07-30).
- Serving from `uploads/` **or** `downloads/`: resolve the name through `realpath` and verify it stays inside the intended folder (prefix check) before streaming.
- Never serve a type the browser will execute same-origin: `core/http/mime.ts` maps `.html` **and `.svg`** to `text/plain` for both folders.
- Validate all request bodies/params with Fastify JSON schemas.

## Dependencies: `npm audit` is top priority

- **`npm audit` must report 0 vulnerabilities, at every severity.** CI fails a PR otherwise (`ci.yml`, "Audit dependencies"). `audit.yml` re-audits `develop` and `main` every day, because advisories are published without any change here.
- **A finding is fixed first.** When `npm install`, CI, the daily audit or anything else shows a vulnerability, stop the current task and fix it before resuming, in its own branch and PR unless it is one line in the PR already open. It is never left for a later plan or a backlog row.
- **Fix in this order, smallest first:**
  1. an update inside the existing ranges (`npm audit fix`, lockfile only);
  2. a direct dependency bump;
  3. a root `overrides` entry pinning the patched version of a transitive package, when upstream still pins the vulnerable one. Its reason goes in `decisions.md`.
- **`npm audit fix --force` is never run blind.** It downgrades or major-bumps whatever it likes; read what it would change, and prefer an override.
- **Prove the fix:** the audit at 0, plus the check of whatever uses the package. For a lint plugin, plant a violation and see it still fire. For a runtime package, run the tests that exercise it.
- **A security release is taken even if it is days old.** The "pin a release at least two weeks old" caution applies to new features, never to the fix for a known vulnerability.
- **No accepted residue without the owner.** If a vulnerability truly cannot be fixed (no patched version, no workable override), stop and ask the owner. Log their decision, the reason and a re-check date in `decisions.md`. Until they decide, the CI gate stays red.

## HTTP API (PLAN-32)

- **Every route ships described**: `tags` (its module), a `summary`, a unique `operationId`, a response entry for **every status it can answer** (the shared `errorResponses(...)` envelope for 4xx; a `400` wherever a request schema exists; `415`/`413` on body routes), and `security: [{ adminSession: [] }]` exactly when `requireAdmin` guards it. `api-coverage.test.ts` enforces all of it.
- **A response schema rewrites bytes**, it is not documentation: Fastify's serializer drops undeclared fields, turns `null` under `string` into `""`, and empties a bare `object`. So nullable fields are type arrays (`['string', 'null']`), free-form objects say `additionalProperties: true`, and properties are listed **in the order the handler builds them**. Server tests run the contract guard in `strict` mode and fail on any byte the schema changed.
- Strings and streams (raw documents, archives, SSE) are not serialized: describe them with `rawBody(mediaType, …)`. Redirects use `redirect(…)`, empty answers `noContent`.
- After changing a route, run **`npm run api:spec`** and commit `server/openapi.json`; `npm test` fails while it is stale.
- A new module's tag gets a one-line description in `TAGS` (`server/src/core/http/openapi-content.ts`), which Swagger UI shows at `/docs` (PLAN-38). The spec must pass Redocly's `recommended` lint (`openapi.test.ts`). An operation that cannot meet a rule joins that rule's reasoned list there, never a blanket disable.
- A new route joins the black-box suite on its own: the fuzzer and the security sweep read it from the spec. It needs one success in `e2e/api/contract.e2e.ts` (a `GET` is covered automatically if `seed.ts` can fill its parameters), because the coverage report fails on any operation that never succeeded (PLAN-33).
- A server test builds its app with `createTestApp(overrides)` from `server/src/testing/app.ts`, never `createApp(loadConfig(...))` by hand.

## API versions (PLAN-37)

- **Every route is versioned from its first commit**: `/api/v1/<module>/…`, or a raw document at `/<kind>/api/v1/:slug`. `api-coverage.test.ts` fails anything else; its allowlist (`/go/:slug`, `/metrics`) names a reason per entry, and a new entry needs one too.
- **v1 only grows.** Add operations, add response fields, add optional request fields. Never remove or rename an operation, a status or a response field, never make a returned field optional, never tighten a request. `openapi-compat.test.ts` fails a PR that does, against `develop`'s spec.
- **A breaking change is a new version for that module alone**: `/api/v2/<module>/…` beside the v1 routes, which keep answering. There is no global v2.
- **Callers build paths from the constant**: `API_V1` in `client/src/core/api.ts` and in `cli/src/core/client.ts`. `client/src/core/no-unversioned-api.test.ts` fails any unversioned `/api/` literal in either tree; its only allowlisted file is the CLI's fallback for pre-PLAN-37 hubs.
- **The old unversioned paths still answer, as v1** (rewritten before routing, `Deprecation` + `successor-version` headers, counted in `bifrost_legacy_api_requests_total`). Never register a route on one, and never remove the rewrite without the owner: removal is a PLAN-99 row, gated on that metric reading zero for a release.

## Testing

- Vitest. Every usecase gets unit tests (repos mocked via interfaces). Routes tested with `fastify.inject`.
- Every plan's acceptance criteria get at least one automated test where feasible; manual steps go in the PR description.
- A "kill test" (SIGINT mid-operation, restart, assert no corruption) is required for any plan touching storage.
- **A new client page ships with a journey** in `e2e/browser/` that declares its route with `routes('/the/path')` (written literally). `routes.spec.ts` reads `App.tsx` as text and fails CI for any route no journey names (PLAN-32a). A `needsHub: false` feature also needs a journey in `e2e/standalone/` naming its root, because `routes.spec.ts` checks `features.ts` per build (PLAN-35).
- `npm run test:e2e` must stay green after `npm run build` and `./bifrost build --standalone`. A failure there is a client break, never a flake to retry. A bug the net finds that is out of a PR's scope is pinned with `test.fail(…)` and a comment naming it, never skipped; the pin comes out in the PR that fixes it. See `docs/testing.md`.

## Repo tasks (`./bifrost`)

- **Every repo task runs through `./bifrost`** (`scripts/bifrost/commands.ts`, one table): `./bifrost help` lists them, `./bifrost help <cmd>` shows what each runs, `./bifrost list --json` gives the whole table. Reach for it before reading a `package.json`.
- **A new script or workflow gets a row in that table in the same change**, with examples. A command only plans an existing npm or shell script; logic stays in that script. `scripts/bifrost/commands.test.ts` plans every example and fails on any npm script, file or compose file that does not exist, and keeps `docker config` equal to CI's compose list.
- **Root `package.json` keeps only what npm, CI, husky and muscle memory need** (`setup dev build start test lint typecheck backup restore api:spec test:e2e test:load prepare`). Variants are flags or subcommands of `./bifrost`, not new root scripts.
- Not the `bifrost` LAN client: that is `cli/`, installed globally. `./bifrost` needs the checkout and never ships.

## Third-party agent skills

- **A skill listed in `skills-lock.json` is reference, not a rule.** Where one disagrees with `.agents/` (rules, decisions, architecture), Bifrost wins, and a skill is never the reason to change a decided choice. Known clashes: `fastify-best-practices` prefers `env-schema` + TypeBox, Node type stripping, `node:test`, `rotating-file-stream` and database plugins; Bifrost uses dotenv + zod, plain JSON Schema route schemas, `tsc`, Vitest, `pino-roll` and repository interfaces. `accessibility` and `web-design-guidelines` flag Heimdall's hidden entry, which is deliberate. `github-actions-hardening` will flag the workflows' tag-pinned actions (`@v4`) rightly, but its fix of letting Dependabot bump SHA pins needs the owner: Dependabot opens npm security updates only. `ponytail` stays at `full` or `lite`: `ultra` pushes back on the request itself, which in plan work is the owner's PLAN file. A tool a skill says to install (`@axe-core/cli`, `@platformatic/flame`) becomes a dependency only through "Dependencies" above.
- **Change them only with the `skills` CLI**, telemetry off: `DISABLE_TELEMETRY=1 npx skills add https://github.com/<owner>/<repo> --skill <name> -a claude-code -y` copies the skill into `.claude/skills/<name>` (it sees `.agents/skills` is the same folder and makes no link) and pins it in `skills-lock.json`; `npx skills check`, then `npx skills update <name>`; `npx skills remove <name>`. Never `--discover`, which installs every other skill of a source. Commit the copy and the lock (cloud sessions start from a clone). Never edit a vendored skill: its lock hash stops matching and an update overwrites it. Bifrost's own guidance goes in `.agents/` or a project skill.
- **Before adding one:** read every file (it runs with the agent's full permissions), see its three security audits pass on skills.sh, and prefer a GitHub source kept by the tool's own maintainers. Never a `*.surge.sh` source.

## Frontend

- Design tokens/themes only via CSS custom properties — never hardcode colors in components.
- Hub/portal cards get their color from the **10-slot card palette** (`--card-1..10`, class `.card-tone-N`). Colour follows **position, per page**: build the grid from an ordered array and render with `cardToneClass(index + 1)` (`core/ui/cardTone.ts`, wraps after 10). Never hand-pick a card color, write a literal `card-tone-N` string, or pass a fixed number — derive from the render index so reordering recolours. Each theme defines its own 10 hues in `client/src/assets/themes/*.json`.
- Responsive-first: layouts verified at 375px, 768px, 1280px.
- No `localStorage` for critical state; server is the source of truth. Allowed non-critical class (per decision log): theme-choice cache, `deviceId`, sky prefs (relic collections, `core/relicPrefs.ts`, and a season's decoration switches, `core/decor/prefs.ts`), draft buffers, and the standalone site's own settings under `bifrost.local.*` (PLAN-35: one browser's preferences with nothing to sync to, read only through `LocalSettingsStore`, which validates every field).
- **Editor drafts go through `core/draftCache.ts`** (`useWorkspaceDraft`, `useDraftOffer`; the four text editors through `core/documentDrafts.ts`), never a key of a feature's own (PLAN-43): one record per tab, editor and workspace, hydrated before its first write, cleared only for this tab's workspace and only after the action succeeded. Anything that must agree across tabs goes in the drafts' IndexedDB coordinator, never `localStorage`.
- **Colour text with `var(--accent-text)`, never `var(--accent)`** (PLAN-40). `--accent` is for fills, borders and the bridge only; `--accent-text` is derived per theme to read at 4.5:1 wherever accent text sits. `themes.test.ts` fails any stylesheet that colours text with `--accent`.
- **A decorative or long-running animation moves only `transform`, `translate` or `opacity`**, never a layout or paint property (`margin`, `top`, `background-position`, a colour): those re-run layout or paint every frame for as long as the tab is open. A shell journey checks every animation on the home page.
- **Seasonal UI is a plug-in season, never shell code.** Decorations that come and go with the season (snow, lights, a footer scene) live in `client/src/seasons/<name>/` (manifest + components), plug into the shell's `DecorSlot`s, and are installed by one line in `app/season.ts`; themes opt in with `--decor-<id>` tokens. Never import a season outside `app/` (the lint's `client-season` element enforces it) or add season-specific code to `core/`, the shell or a theme schema. `client/src/seasons/README.md` has the add/remove steps.
- **A short looping decoration is a Web Animation (`element.animate`, with an `id`), not a CSS animation**, and CSS keyframes hold literal values, never `var()`. React listens for `animationiteration`, so every CSS iteration wakes the main thread and restyles every animated element (the Yule world measured 0.9 s of every 3 s, then 3 ms as Web Animations), and a `var()` in keyframes keeps an animation off the compositor. Measure a decoration's main-thread cost against a theme without it (CDP `Performance.getMetrics`: `TaskDuration`, `RecalcStyleCount`) before shipping it; `base.css` cannot still a Web Animation, so the effect that starts one depends on `useReducedMotion()` (`core/ui/useReducedMotion.ts`) and stops it, and starts it again, the moment the setting changes. **Many elements looping for as long as a tab is open move by `transform`, not the individual `translate`/`rotate`/`scale` properties**: WebKit's Linux builds (CI's) hand a `transform` animation to the compositor but may run an individual-property one on the main thread (the Yule snow stalled WebKit's frames with `translate`). **No CSS `filter` (`blur()`, `drop-shadow()`) on an element that moves for as long as a tab is open, nor on its ancestors**: a software compositor (WebKit in CI's headless containers) re-applies it every frame, and a hundred snowflakes with filters starved WebKit's animation frames for seconds; draw the effect into a gradient instead.
- **Anything in the shell that pulls in a heavy library** (the Markdown stack, `qrcode`, `mermaid`, pdf.js, CodeMirror) is `lazy()` with `withChunkTimeout`, inside `core/ui/ChunkBoundary`, so a chunk that cannot be fetched costs that piece, not the page or the app. A hub-only `import()` sits inside the `__HUB__` branch, or the standalone build ships it.
- **The bundle budget** (`client/bundleBudget.ts`) fails the build when a forbidden package reaches the first load, the first load grows past `FIRST_LOAD_BUDGET_BYTES`, or its CSS grows past `FIRST_LOAD_CSS_BUDGET_BYTES`. When the growth is intended, raise the figure in the same PR, with the measured size beside it.
- **A page's or panel's own styles go in a stylesheet that page or panel imports** (PLAN-41): `features/<name>/<name>.css`, or beside a lazily rendered core component (`core/ui/tree-view.css`). Vite loads it with that chunk and waits for it, so nothing paints unstyled. `app.css` and `ui.css` hold the shell, the shared controls and what several pages share; they are inlined into every HTML file (`client/inlineCss.ts`), so every rule there is paid for on every first load. Anchor a page's rules on its own classes: a bare `.btn` or `.field__input` rule in a page's stylesheet would restyle every page once that one had loaded. A shared base that pages override at equal specificity stays global (the Markdown surface, `.md-preview`), because only the global sheet is sure to come before every page sheet; the order of two lazy sheets is Vite's and the visitor's.
- **A new first-paint font goes into `PRELOADED_FONTS`** in `client/fontPreload.ts`; the build fails if a listed font is missing.
- **The boot-time theme lands without transitions** (`core/theme`, `theme-instant`); only a visitor's own pick fades. Don't add a transition that fires when the theme is first applied.

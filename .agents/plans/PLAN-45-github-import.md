# PLAN-45 — Import from a GitHub link: a file, a Gist or a README, in all four editors

## Goal

Give Runestone, Edda, Groot and Atlas a **From URL** action beside Import. The visitor pastes a public GitHub file link or a Gist link, and the file lands in the editor exactly as if they had picked it from disk; in Edda a repository link loads that repository's README. The browser talks to GitHub's public REST API directly: Bifrost's server is not involved, so the feature works the same on the hub and on the standalone site, and nothing of the visitor's own is sent anywhere. One shared dialog (`core/ui/ImportFromUrl`) and one small client (`core/github/`) serve all four editors; each editor passes only what it accepts. Two things ride along because the feature is not honest without them: a `.json` file that is really JSONC (a `tsconfig.json`) opens as JSONC by **one rule for the file picker, a drop and a URL**, and a link `…/runestone?from=<github-url>` (also `/edda`, `/groot`, `/atlas`) opens the dialog prefilled so a README badge can say "open in Bifrost". The name is literal ("From URL"); no lore name is invented.

## Gate

None: PLAN-43 (#122) and PLAN-44 (#127) have merged, and this plan is independent of PLAN-46 and PLAN-47 (owner, 2026-11-28). Single PR. It shares `core/github/request.ts` and the e2e GitHub stub with PLAN-46; whichever of 45 and 46 lands first creates each exactly as "The shared client" and "The shared e2e stub" below specify, and the other reuses them unchanged.

## Verified against the codebase, not assumed

Re-verified 2026-11-29 against `develop` at `e2e1ff8`, after PLAN-43 and PLAN-44 merged.

- **Each editor already has one import funnel, and it takes a `File`.** `RunestonePage` has `importFile(file)`; `EddaPage`, `GrootPage` and `AtlasPage` have `importText(name, content, sizeBytes)`, which their picker calls as `importText(file.name, await file.text(), file.size)`. Each applies the document cap (`config.maxDocKb × 1024`, a build constant since PLAN-35), sets the buffer and the title from the file name, and toasts through the page's `ok`/`fail`; the drop alone checks the extension (`.json`/`.jsonc`/`.jsonl`; `.md`/`.markdown`/`.txt`; `.yaml`/`.yml`; `.xml`/`.plist`). Atlas's also refuses a binary plist with a `plutil` hint. PLAN-44 made Runestone read a JSONL file from its **bytes** (`decodeJsonlFile(await file.arrayBuffer())` refuses non-UTF-8 and a CR not followed by LF, and reports a byte-order mark), so the shared dialog hands the editor a **`File`** built from the downloaded bytes and the picker's own code runs on it unchanged. A URL import is a third caller of the same funnel, which is what makes the three entry paths agree on caps, titles, toasts and JSONL's byte rules.
- **A `.json` file always opens as strict JSON today.** `formatOfFile(name, type)` (inline in `RunestonePage`) maps `.jsonl`, `.jsonc` and `.json` (or their media types) to a format on the name alone, so a `tsconfig.json` full of comments opens red, which is this plan's own example. `validateJson(text, format)` in `core/json` already validates any format, and `core/contentFormat/registry.tsx`'s JSONC entry already uses the test "strict fails, JSONC passes". The new rule reuses both; it needs no parser.
- **Drafts are per tab, and an import writes none.** PLAN-43 moved every editor's recovery into `core/draftCache.ts` (one record per tab, editor and workspace, mirroring the buffer; `rules/coding.md` forbids a feature's own key). An import only sets the buffer, so the record follows it and this plan adds nothing there. Today the picker replaces a non-empty buffer with no confirmation, and a URL import behaves the same way.
- **The client contacts no other host today**, and the e2e net treats that as a rule: `e2e/support/guard-fixture.ts` installs a **context-level** route that aborts every non-loopback request (`isExternal`, `guards.ts`) and records an `external` violation. Playwright runs a **page-level** route before a context-level one, so a spec that stubs GitHub with `page.route` never reaches the guard's handler, while an unstubbed GitHub call still fails the test. The design leans on that precedence, so the first e2e task proves it before anything is built on it.
- **The standalone checks do not trip on `https://api.github.com/…`.** `scripts/check-standalone.ts` fails on the substrings `/api/`, `EventSource` and `/go/`; `no-unversioned-api.test.ts` flags a quoted `/api/` not followed by `v<n>`. `https://api.github.com/repos/…` contains `/api.`, not `/api/`. A unit test builds the real request strings and runs both patterns over them, so a later edit cannot break this unseen.
- **All four features are `needsHub: false`** (`core/features.ts`), so the import ships in the standalone build and must work with no hub. It is not wrapped in `hubOnly`/`__HUB__`: it never touches a Bifrost path.
- **Nothing blocks a cross-origin fetch.** No CSP is set by the web host, by `nginx-standalone.conf` or by the client's HTML; the only CSP is the API server's own `/docs` page. A CSP added later needs `connect-src https://api.github.com` (decisions.md row). Both web servers send `Referrer-Policy: strict-origin-when-cross-origin`; the request overrides it with `no-referrer`.
- **The routes.** `/runestone`, `/edda`, `/groot` and `/atlas` are the unsaved editors; `/<root>/:slug` renders the same page component for a saved document (`hubRoute`). `?from=` is honoured only on the former. It adds no first path segment, so `reserved-roots.ts` is unchanged. The standalone canonical link is built from the page path alone (`app/standaloneSeo.ts`), so a `?from=` URL does not create an indexable duplicate.
- **`Modal` is minimal.** `core/ui/Modal.tsx` (`open`, `title`, `onClose`, `children`) closes on the scrim and its close button only: no Escape key, no focus move on open, no focus return. Two other features use it (`variant/LibraryPicker`, `file-transfer/RenameUploadModal`), so the dialog adds those behaviours itself rather than change what they do.
- **Existing parts to reuse.** `Modal`, `Input` in `core/ui/Field.tsx`, `Button`, `LinkIcon`, `core/copy`'s `copyText`, `core/log.ts`, `core/format`'s `formatBytes`, and the per-page guides `client/src/assets/guides/{json,markdown,yaml,xml}.md`. `core/api.ts` is the **Bifrost** client (it adds `API_V1` and the hub-closed errors) and is deliberately not used for GitHub.
- **A live probe was made while drafting, and it was partial.** This session's proxy allows only repository-scoped GitHub calls and sends its own credentials, so the rate limit it showed (15,000) says nothing about an anonymous visitor. What it did show, on `GET /repos/{owner}/{repo}/contents/package.json`: `Access-Control-Allow-Origin: *` and an `Access-Control-Expose-Headers` list that includes `ETag`, `Retry-After` and every `X-RateLimit-*` header. Everything else about GitHub below (the anonymous 60 an hour, the raw media type, the Gist shape, truncation, conditional requests) is from GitHub's documentation and is what the spike in Decisions verifies.
- **The marketing copy makes an absolute promise.** `core/seo.ts` says of Runestone "nothing leaves your browser" (line 57). With From URL, a request does leave when the visitor asks for it, so the sentence needs to say what is true: the document never leaves. Saga's "it never leaves your browser" is about Saga and stays.

## Scope

**In:**

- `client/src/core/github/`: a URL parser, the shared request client (`request.ts`, specified below) and the import orchestration over them, with typed errors and one message per failure.
- `client/src/core/ui/ImportFromUrl.tsx` (+ its own `import-from-url.css`): the dialog, with the input, the Gist file list, the failure line, the remaining GitHub budget, the privacy line and **Copy link**.
- A **From URL** button next to Import in all four editors, on the unsaved and the saved-document route alike (Import is on both), feeding each editor's own import funnel (`importFile` in Runestone, `importText` in the others).
- What loads: a file link (`github.com/…/blob/…`, `…/raw/…`, `raw.githubusercontent.com/…`), a Gist link (`gist.github.com/…`, `gist.githubusercontent.com/…`, with or without a revision), and, **Edda only**, a repository or `/tree/…` link, which loads that directory's README.
- `resolveImportFormat` in `core/json/`, used by Runestone's picker, drop and URL import alike, so a `.json` that is JSONC opens as JSONC with one notice.
- `?from=` prefill on the four unsaved routes.
- The privacy line in the dialog, the copy fix in `core/seo.ts`, the four guides, `README.md`, a `docs/github-import.md`, and the e2e guard's comment.
- Tests, including journeys for all four editors in both builds with GitHub stubbed.

**Out:**

- Private repositories, tokens, sign-in or any stored credential. Import is anonymous; a private link answers "not found".
- Saving or committing back to GitHub, creating Gists, and any other write.
- Importing a folder, several files at once, or a whole repository. A Gist with several files lets the visitor **pick one**.
- Other editors and tools (Variant, Loki, Saga, Brotli, Pensieve). `core/github/` and the dialog are built so they can adopt it later; this plan does not.
- Other forges (GitLab, Bitbucket, GitHub Enterprise) and `#L10-L20` line fragments (ignored, the whole file loads).
- Fetching on page open. A `?from=` link prefills; it never requests.
- A Heimdall switch to disable the feature (decision below), a server-side proxy or cache for GitHub, and any CLI change.
- Changing what JSONC, JSONL, YAML, XML or Markdown *mean*: this plan only decides which Runestone format an imported file opens as.

## Decisions & reasoning

### One dialog for four editors; each editor says only what it accepts

The four pages already duplicate their import code, and features may not import each other, so a shared control belongs in `core/ui/`. It takes the editor's rules (`accepts(name)`, a label for refusals, `readme`, `maxBytes`) and hands back a `File` to the editor's own import funnel. The editor keeps everything that is its own: the cap check, the title, Atlas's binary-plist refusal, Runestone's format. The dialog therefore cannot drift from the picker and the drop, because it ends in the same function.

```ts
// core/github/import.ts
export interface ImportRules {
  /** Does this editor open a file with this name? The same test its drop uses. */
  accepts(name: string): boolean;
  /** For refusals: "`.json` and `.jsonc` files". */
  acceptsLabel: string;
  /** Edda only: a repository or /tree/ link loads that directory's README. */
  readme?: boolean;
  /** The editor's document cap in bytes; null = none. */
  maxBytes: number | null;
}

export interface GistEntry {
  name: string;
  sizeBytes: number;
  language: string | null;
  /** The text, when the Gist API sent it whole; null when `truncated`. */
  text: string | null;
  /**
   * Set only when `truncated` and the full text can be fetched (spike item 3).
   * An entry with both `text` and `rawUrl` null cannot be imported: the dialog
   * lists it as too large and points at GitHub.
   */
  rawUrl: string | null;
}

export type ImportOutcome =
  /** A `File` built from the downloaded bytes, so the editor's picker code runs on it unchanged. */
  | { kind: 'file'; file: File; rate: RateInfo | null }
  | { kind: 'pick'; entries: GistEntry[]; preselect: string | null; rate: RateInfo | null };

/** Parse, fetch, and decide. Throws `GithubError` or `ImportRefusal`; never returns a partial file. */
export function resolveGithubUrl(input: string, rules: ImportRules, fetchImpl?: typeof fetch): Promise<ImportOutcome>;

/**
 * The file a visitor chose from a `pick` outcome: its text as sent, or fetched
 * from `rawUrl` when it was truncated. Applies `rules.maxBytes` either way.
 */
export function loadGistEntry(entry: GistEntry, rules: ImportRules, fetchImpl?: typeof fetch): Promise<File>;

/** A refusal whose `message` is already written for the visitor. */
export class ImportRefusal extends Error {}
```

```ts
// core/ui/ImportFromUrl.tsx
export interface ImportFromUrlProps {
  open: boolean;
  onClose: () => void;
  rules: ImportRules;
  /** The editor's own import path: cap, title, format, toast. Called once, then the dialog closes. */
  onImport: (file: File) => void | Promise<void>;
  /** Prefill from `?from=`; the dialog requests nothing until Load is pressed. */
  initialUrl?: string;
}
```

### The browser calls GitHub directly; the hub never proxies

A server-side fetch would turn the hub into a fetcher of arbitrary URLs for anyone on the LAN (an SSRF surface the project has no other instance of), would break the standalone site (no server to ask), and would put GitHub's rate budget on the hub's one IP instead of each visitor's. Direct calls cost nothing to build and leave the server untouched. What GitHub learns: what any HTTP request carries (the visitor's IP, their browser's `User-Agent` and language headers), the path asked for, and the page's `Origin` (CORS sends it and a page cannot suppress it). It does not get a referrer, cookies or any of the visitor's document: `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`. A hub with no internet answers "Couldn't reach GitHub", and the editor is unharmed.

### Anonymous only, so requests are scarce and every one is spent deliberately

GitHub's anonymous limit is 60 requests an hour **per IP**, so every device on a household LAN, and everyone behind one office NAT, shares one budget. The design follows from that. A request happens only on a click (never on typing, never on page open, never on a link), a failed 404 costs a request like any other, and the dialog shows what is left (`X-RateLimit-Remaining`, when GitHub exposes it) after every call and the reset time when it runs out. The request leaves the browser's HTTP cache in its default mode, so GitHub's `ETag`/`Cache-Control` let a repeated import of the same file be served or revalidated by the browser (a `304` is documented as not counting against the limit; the spike confirms). A token would lift the limit and is out of scope on purpose: it is a secret the browser would have to keep, and `rules/coding.md` allows no `localStorage` for anything critical.

### Which API: the Contents API with the raw media type, read under the cap

For a file the request is `GET /repos/{owner}/{repo}/contents/{path}?ref={ref}` with `Accept: application/vnd.github.raw+json`, which answers the file's bytes directly for files up to 100 MB. The body is read as a stream and **aborted the moment it passes the editor's cap**, so an oversized file costs a few kilobytes of download and the same "That file is over the … limit." the picker says. (Every supported browser exposes `response.body` as a stream; where one did not, the client falls back to `text()` and applies the cap after the download, which is what the picker does with a local file. The refusal is unconditional; the early cut-off is not.) This drops the usual base64 route (JSON, a 1 MB ceiling, a third larger on the wire, a decode step) and the metadata GitHub also sends, none of which the editors use: the name comes from the link and the size from the bytes. The plan's alternative was `raw.githubusercontent.com`, which is CORS-open too; it is not the primary because the REST API is the documented, stable contract and its limit is documented, while the raw host's throttling is not. For a README the name is **not** in the link and a repository's README may be `README.rst`, so that one endpoint (`GET /repos/{owner}/{repo}/readme[/{dir}]?ref=`) is read as JSON (`name`, `size`, base64 `content`) and decoded; a README over 1 MB (GitHub documents that such a file's `content` arrives empty) is refused with a link to open it on GitHub.

⚠️ `Accept` is a CORS-safelisted header, so the request needs **no preflight**; any other header would add one, and a preflight is a second round trip that GitHub may answer differently. The request therefore sends no `Authorization`, no `X-GitHub-Api-Version` and no JSON `Content-Type` on a GET. If the spike finds the raw media type unusable from a browser (a preflight, or the type not honoured), the fallback is the default JSON response with base64 decoding for files up to 1 MB and a refusal pointing at the file's page above that.

### A link's ref and path are split by trying the shortest ref first

`/blob/release/1.90/src/a.json` is ambiguous: the ref may be `release` or `release/1.90`, and the Contents API wants them apart. The parser keeps the segments after `blob`/`raw`/`tree` (or after `refs/heads/` or `refs/tags/`, which are stripped) and yields up to **three** candidate splits, shortest ref first. The orchestrator tries them in order and stops at the first answer that is not a `404`; any other status (a rate limit, a network error) stops the walk at once, since a later candidate would meet the same thing. So a `main` or tag link costs **one request**, `release/1.90` two, and a ref of more than three segments is unsupported and refused with that reason (the stated limit of the shortcut). A 40-hex ref is always a single candidate. The extension test runs on the **last path segment before any request**, so a wrong file type spends no budget.

⚠️ A `404` is three things at once: the file does not exist, the ref does not exist, or the repository is private. The message says so ("GitHub couldn't find that. Check the link; a private repository answers the same way") and never claims one. After the walk fails on every candidate the same message is shown, once.

### What loads: the editor's own extension rule, decided from the link before any request

The test is the drop's own, so the three paths agree: Runestone `.json`, `.jsonc` and `.jsonl`, Edda `.md`/`.markdown`/`.txt`, Groot `.yaml`/`.yml`, Atlas `.xml`/`.plist`. Content sniffing was rejected because the owner asked that the paths behave the same, and an extensionless file the picker would not take should not load by URL either. The stated limit is the same as the drop's: dotfiles with no extension (`.babelrc`) do not import. A `/tree/…` or bare repository link in an editor that has no README rule answers "paste a link to a file" (it never costs a request); a link in a Bifrost editor of the wrong type answers "Runestone opens .json and .jsonc files; this one is `x.yaml`" and names the right editor when one exists.

### Gists: one request, a picker only when there is a choice

`GET /gists/{id}` (or `/gists/{id}/{revision}` for a link with a revision) returns every file with its text, so picking costs no second request. The orchestrator keeps only the files the editor accepts. **One** loads at once. **Several** are listed in the dialog (name, size, language); a `#file-<name>` fragment on the link (GitHub's anchor: the name lower-cased, every non-alphanumeric run turned into `-`) preselects the matching entry. **None** says what the Gist does hold. A file marked `truncated` is fetched from its `raw_url` on choosing it; if that host is not CORS-open (spike), the entry is listed as too large to import and the dialog says to open it on GitHub. A file over the cap is refused with the same cap message.

### One rule decides which format a `.json` file opens as, for every Runestone entry path

`resolveImportFormat(name, type, text)` in `core/json/importFormat.ts` replaces the inline `formatOfFile`, and is what `importFile` calls for the picker, the drop and the URL import alike (it runs on the text, after `file.text()`; the JSONL branch, which reads bytes under PLAN-44's rules, is untouched):

1. a `.jsonl` name or `application/jsonl` → JSONL; a `.jsonc` name or `application/jsonc` → JSONC, always, as PLAN-42 says;
2. a `.json` name or `application/json`: clean as strict JSON → JSON; **fails strict but clean as JSONC → JSONC, with the notice** "Opened as JSONC: it has comments or trailing commas"; fails both → JSON, so the errors show as they do today;
3. any other name → `null`, the current format is kept (the toast is unchanged).

⚠️ A `.json` file that is valid strict JSON is never promoted, whatever it looks like; promotion needs the strict parse to **fail** and the JSONC parse to pass. The second parse therefore runs only for a file that was about to open red, so a 2 MB strict document pays nothing extra. This changes what the picker and the drop do for a commented `.json` (it used to open red); the owner chose this on 2026-11-28 ("make them behave the same"), and the change is in the PR body as a deviation from PLAN-42's "`.json` selects JSON". Edda, Groot and Atlas have no format to choose, so they take nothing from this.

### Edda loads a repository's README

A repository link is the first thing someone pastes into a Markdown editor. `readme: true` makes `github.com/{o}/{r}` load `GET /repos/{o}/{r}/readme`, and `…/tree/{ref}[/{dir}]` load `…/readme[/{dir}]?ref={ref}` through the same split walk. The README's name decides acceptance: `.md`, `.markdown`, `.txt` and the extensionless `README`; anything else (`README.rst`) is refused by name ("This repository's README is README.rst; Edda opens Markdown and text"). The imported title is the file's name without its extension, which is `README`.

### `?from=` prefills and waits for one click

The four unsaved editors read `from` once on mount, open the dialog with it as `initialUrl`, and remove the parameter with `replace` navigation so Back does not reopen it. Nothing is requested, nothing in the buffer or the draft is touched, and Esc closes it. Load then behaves as the file picker does (it replaces the buffer with no confirmation, exactly as the picker does today). This protects three things at once: a crawler or a link preview that runs the page's JavaScript cannot spend the shared budget, an opened link cannot overwrite work, and the visitor sees exactly what will be fetched. A saved document's page (`/<root>/:slug`) ignores the parameter, because opening a link must not offer to overwrite a saved document. The dialog's **Copy link** builds `${origin}${pathname}?from=${encodeURIComponent(url)}` from a parsed GitHub URL, so the feature can be used without hand-writing the parameter. On the LAN hub that link is only useful on the LAN; on the public standalone site it works for anyone.

### The dialog says what happens, and the copy stays true

A permanent line in the dialog: "Fetched straight from GitHub by your browser. Bifrost's server is not involved; GitHub sees your IP address and which file you asked for." `core/seo.ts`'s Runestone description changes from "nothing leaves your browser" to "your document never leaves your browser", which stays true. The four guides gain a short "Import from a GitHub link" paragraph (what links work, the limit, and that it is the one thing in the editor that contacts another site). The e2e guard's comment ("such a request is a bug or a leak") gains the one deliberate exception.

### Failures are named, logged without the link, and never leave the editor in a half state

Each `GithubError` kind has one message, **written in `request.ts` itself** so a second caller (PLAN-46) shows the same words: rate-limited ("GitHub's anonymous limit is used up for this network. It resets at 14:32"), not-found (above), too-large (the editor's cap message, which `import.ts` words because it knows the cap), timeout (15 s), network ("Couldn't reach GitHub. Check your connection"), other ("GitHub answered with an error (503)"). `GithubError.message` is therefore already written for the visitor, as `ImportRefusal.message` is. The dialog stays open and the editor's buffer is unchanged on every failure. A failure is logged through `core/log.ts` with `{ kind, status }` and **never the link, owner, repository or path**: a private repository's name must not reach the hub's log archive through the client-log relay. A deliberately silent `catch` carries its reason, as the rules ask.

### No Heimdall switch

A household that does not want browsers contacting GitHub could want an off switch. It is left out: the action is a visible click, the standalone site has no Heimdall to hold the setting, and a setting every editor must respect is more surface than the risk. The decision is logged so the owner can reverse it.

### The shared client: specified here, created by whichever plan lands first

PLAN-45 and PLAN-46 need the same request code, and the gates are independent, so the client's contract is fixed here and PLAN-46 repeats it verbatim. Whichever plan lands first creates `client/src/core/github/request.ts` and its test exactly as below; the other finds it present and reuses it unchanged, and its task list says "create if absent". The whole contract, **including `POST`**, is built and tested here even though this plan only calls `GET`, so the file is identical whichever plan creates it.

```ts
// core/github/request.ts
export const GITHUB_API = 'https://api.github.com';

export interface RateInfo {
  limit: number | null;
  remaining: number | null;
  /** When the window resets; null when the header is missing or unreadable. */
  resetAt: Date | null;
}

export type GithubErrorKind =
  | 'rate-limited' // 403 or 429 with remaining 0 or a Retry-After
  | 'not-found' // 404; a private repository answers this too
  | 'too-large' // the body passed maxBytes
  | 'timeout'
  | 'network' // fetch rejected: offline, DNS, blocked
  | 'http'; // any other non-2xx, including a 403 that is not a rate limit

export class GithubError extends Error {
  constructor(
    readonly kind: GithubErrorKind,
    message: string,
    readonly status: number | null,
    readonly rate: RateInfo | null,
  ) {
    super(message);
  }
}

export interface GithubRequest {
  /** Path and query under api.github.com, starting with `/`. */
  path: string;
  method?: 'GET' | 'POST';
  /** The Accept header. Keep it a safelisted value: no preflight. */
  accept?: string;
  /** POST only. A non-safelisted contentType makes the browser preflight. */
  body?: { contentType: string; text: string };
  /** Abort the body once it passes this many bytes; null or omitted = no cap. */
  maxBytes?: number | null;
  /** Default 15_000. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GithubResponse {
  status: number;
  contentType: string;
  bytes: Uint8Array;
  rate: RateInfo;
}

/** Always `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `mode: 'cors'`, default cache mode. */
export function githubRequest(request: GithubRequest, fetchImpl?: typeof fetch): Promise<GithubResponse>;

/** UTF-8, non-fatal: the same decoding `File.text()` does for the picker. */
export function decodeUtf8(bytes: Uint8Array): string;

/** "It resets at 14:32", or "It resets within the hour" when the time is unknown. */
export function resetPhrase(rate: RateInfo | null): string;
```

### The shared e2e stub: specified here, created by whichever plan lands first

PLAN-46's journey stubs GitHub the same way, under the same independence, so the helper's contract is fixed here too and repeated word for word there. Whichever of 45 and 46 lands first creates `e2e/support/github-stub.ts` and its unit test exactly as below; the other reuses it unchanged.

```ts
// e2e/support/github-stub.ts
export interface StubbedRequest {
  method: string;
  url: string;
  /** The request body, or null when there is none. */
  body: string | null;
}

export interface StubReply {
  status?: number; // default 200
  headers?: Record<string, string>; // merged over the CORS defaults
  body: string;
}

/** Return a reply to answer, or undefined to leave the request unhandled. */
export type StubHandler = (request: StubbedRequest) => StubReply | undefined;

export interface GithubStub {
  /** Every request the page made to a stubbed host, preflights (`OPTIONS`) included, in order. */
  requests: StubbedRequest[];
  /** Requests the handler left unanswered; each was answered 404. */
  unhandled: StubbedRequest[];
  /** Fails the test when `unhandled` is not empty; every spec calls it in `afterEach`. */
  assertNoUnhandled(): void;
}

/**
 * Registers page routes (never context routes, so the e2e guard's abort is not
 * reached) for `api.github.com` and `gist.githubusercontent.com`. Every reply
 * carries `Access-Control-Allow-Origin: *` and exposes the `X-RateLimit-*` and
 * `Retry-After` headers; an `OPTIONS` preflight is answered by the stub itself
 * and recorded, so a test can assert that none happened.
 */
export function stubGithub(page: Page, handler: StubHandler): Promise<GithubStub>;
```

### Verify first: what GitHub does from a real browser, and what changes if it differs

A spike runs in headless Chromium **and** WebKit from a page on a foreign origin (a localhost origin, and a second host name for the cross-origin case), against the real, anonymous API, on a network whose IP is not this session's (the owner runs it if the implementer's environment cannot reach GitHub anonymously, and the result goes in the PR). It answers six things, and the plan says what each answer changes:

1. **CORS and preflight.** A `GET` with `Accept: application/vnd.github.raw+json` is not preflighted and its `X-RateLimit-*` headers are readable. *If a preflight is required or the headers are hidden:* the fallback above (default JSON + base64) applies, and the remaining-budget line is dropped for the calls where the headers cannot be read.
2. **The raw media type on a symlink, a submodule and a file over 1 MB.** *If it answers JSON for a symlink or submodule:* the content type is checked and the link refused as "not a file". *If the large file is refused:* the 1 MB fallback above.
3. **The Gist API.** The `files` shape, `truncated`, the revision endpoint, and whether a truncated file's `raw_url` host is CORS-open. *If it is not:* truncated entries are listed as too large (already the plan).
4. **Conditional requests.** That a repeated import is served from cache or answered `304`, and that a `304` does not decrease `X-RateLimit-Remaining`. *If it does:* the dialog says nothing about caching and the budget line is the only mitigation.
5. **A `404` and the limit.** That a `404` decreases the remaining budget (assumed). *If it does not:* the split walk is free and its cap of three can rise.
6. **The README endpoint**, its `name`, `encoding`, and what it answers for a missing README and for a directory. *If the shape differs from the documented one (a different name field, or a missing README answered other than `404`):* only the README branch of `import.ts` and its refusal message change; nothing else depends on it.

The result is recorded in the PR body; only what it changes is written into code.

## API contracts

None on Bifrost's API: no route, no `server/openapi.json` change, no database change. Every call is browser → GitHub:

| Method & path (on `https://api.github.com`) | Purpose | Notes |
| --- | --- | --- |
| `GET /repos/{owner}/{repo}/contents/{path}?ref={ref}` | A file's bytes | `Accept: application/vnd.github.raw+json`; read under the cap; up to three tries per link |
| `GET /repos/{owner}/{repo}/readme[/{dir}]?ref={ref}` | A directory's README (Edda) | Default JSON (`name`, `size`, base64 `content`) because the name is not in the link |
| `GET /gists/{id}[/{revision}]` | Every file of a Gist, with text | One request; `truncated` files are fetched from their `raw_url` |
| `GET {raw_url}` (`gist.githubusercontent.com`) | The full text of a truncated Gist file | Only on choosing such a file; subject to spike item 3 |

## Task checklist

- [ ] **Re-verify, then spike**
  - [ ] Run the six-point spike above in Chromium and WebKit against the real API, anonymously; write each outcome and any change to the design in the PR body.
  - [ ] Prove the e2e precedence: a spec's `page.route('https://api.github.com/**')` fulfils a request the context-level guard would abort, and the same request without the stub is still an `external` violation. Pin both in `e2e/support/guards.test.ts` or a guard spec.
- [ ] **The shared client** (create `request.ts` and its test only if absent)
  - [ ] `client/src/core/github/request.ts` exactly as specified: `githubRequest`, `GithubError`, `RateInfo`, `decodeUtf8`, `resetPhrase`, `GITHUB_API`. Rate headers parsed defensively (missing, non-numeric); `403`/`429` is `rate-limited` only with remaining `0` or a `Retry-After`; the body is read as a stream and aborted past `maxBytes`, with a `Response.text()` fallback when `body` is absent; a timeout and a caller's `signal` both abort; `fetch` rejection is `network`.
  - [ ] `client/src/core/github/request.test.ts`: every error kind, rate parsing, the cap (a stream that never ends is cut), timeout, a caller abort, `POST` with a body and content type, the request init (`credentials`, `referrerPolicy`, no extra headers), and `decodeUtf8` against `File.text()` on a BOM and invalid UTF-8.
- [ ] **Parsing and orchestration**
  - [ ] `core/github/url.ts`: `parseGithubUrl(input)` for every shape in the table of cases below, scheme optional, host exact (`github.com`, `www.github.com`, `raw.githubusercontent.com`, `gist.github.com`, `gist.githubusercontent.com`), no userinfo or port, owner/repo checked against `^[A-Za-z0-9._-]+$`, any `..` or empty segment refused, every path segment `encodeURIComponent`-ed when the request is built, `refs/heads/` and `refs/tags/` stripped, the Gist fragment kept as a hint, and `candidateSplits()` yielding at most three splits, shortest ref first, one for a 40-hex ref.
  - [ ] `core/github/import.ts`: `resolveGithubUrl`, `loadGistEntry`, `ImportRules`, `GistEntry`, `ImportOutcome`, `ImportRefusal`, as specified. Extension test before any request; the split walk (stop on non-404, stop at once on anything else); README handling for `readme: true`; the Gist filter and `preselect`; truncated-file fetch; the cap on every path.
  - [ ] `core/github/url.test.ts` and `import.test.ts` with a stubbed `fetch`: the table of cases, the request counts (one for `main`, two for a slashed branch, one for a Gist, none for a refused extension or a folder link), and the failure messages. A test builds the real request strings and runs `check-standalone`'s needles and `no-unversioned-api`'s pattern over them.
- [ ] **One format rule**
  - [ ] `core/json/importFormat.ts`: `resolveImportFormat(name, type, text)` as specified, exported from `core/json/index.ts`, with `FORMAT_FILE` as its one source for extensions.
  - [ ] `importFormat.test.ts`: `.jsonc` over strict content, `.json` strict, `.json` with a comment, `.json` with a trailing comma, `.json` broken both ways, `.jsonl`, an unknown name, a large strict document that does not run the second parse.
  - [ ] Runestone's picker, drop and URL import call it; the notice text is one constant. The drop's extension test and the picker's `accept` come from the same list.
- [ ] **The dialog**
  - [ ] `core/ui/ImportFromUrl.tsx` + `import-from-url.css` (tokens only, `--accent-text` for any accent text, anchored on its own classes): labelled input, Load (Enter submits), busy state, the failure line (`role="alert"`), the Gist list with preselect, the remaining-budget line, the privacy line, **Copy link** (disabled until the input parses). `Modal` has no Escape key or focus handling and two other features rely on it as it is, so the dialog adds its own: focus moves to the input on open, Esc closes it, and focus returns to the From URL button on close. The scrim and the close button still work through `Modal`, which is left unchanged.
  - [ ] `ImportFromUrl.test.tsx`: success, each failure, a Gist with one file, several (choosing one, including a truncated entry fetched on choosing and an entry that cannot be imported), none and a preselect, `initialUrl` shows and does not request, Copy link, focus into the input on open, Esc closes, focus back on the button.
- [ ] **The four editors**
  - [ ] Runestone, Edda, Groot, Atlas: a **From URL** button beside Import (both routes), the dialog with the editor's `ImportRules`, `onImport` into its own funnel (`importFile` in Runestone, `importText` in the others). Edda sets `readme: true`. Check the toolbar at 375, 390×664 (WebKit's phone), 768 and 1280: PLAN-42's switch added a row on a phone, so a wrapped button must not push the editor under the fixed bottom nav.
  - [ ] `?from=` on the four unsaved routes only: open prefilled, strip the parameter with `replace`, no request.
  - [ ] Each page's test file gains: From URL imports through the funnel (cap, title, toast), and a saved-document route ignores `?from=`.
- [ ] **Copy and docs**
  - [ ] `core/seo.ts` Runestone description ("your document never leaves your browser"); keep `seo.test.ts` in step.
  - [ ] The four guides: a short "Import from a GitHub link" paragraph each. `docs/github-import.md` (what is requested, what GitHub sees, the 60-an-hour limit, ref splitting, troubleshooting). `README.md`'s four editor lines.
  - [ ] At implementation: `context/architecture.md` (a "GitHub from the browser" paragraph), `tech-stack.md` (a row: GitHub's public REST API, no dependency) and `project-structure.md` (`core/github/`); then, as `rules/git.md` says, mark the plan `done` in `memory/progress.md`, remove its row from `plans/README.md`, delete this file, and add `decisions.md` lines for any deviation.
- [ ] **End to end**
  - [ ] `e2e/support/github-stub.ts` (create only if absent) exactly as "The shared e2e stub" specifies, with a unit test of the reply defaults, the preflight answer and `assertNoUnhandled`; every GitHub spec calls `assertNoUnhandled()` in `afterEach`.
  - [ ] `e2e/browser/github-import.spec.ts`, declaring `routes('/runestone', '/edda', '/groot', '/atlas')`: each editor imports a file and (Edda) a README; Runestone imports a commented `tsconfig.json` as JSONC; a slashed branch makes two requests; a Gist with several files lets the visitor pick; a rate limit shows the reset time; an unstubbed GitHub call fails the guard; a `?from=` link prefills and makes no request; a saved document ignores it.
  - [ ] `e2e/standalone/standalone.spec.ts`: the same import in each editor from the standalone build, with no hub.
  - [ ] The e2e guard's header comment names the one deliberate exception.

## Acceptance criteria

1. Runestone, Edda, Groot and Atlas each show a **From URL** button beside Import, on the unsaved and the saved-document route, and it opens a dialog.
2. A public GitHub file link (`blob`, `raw`, `raw.githubusercontent.com`) whose name the editor accepts loads into that editor through the editor's own import funnel: the same cap, title and toast as the file picker (and, for `.jsonl`, the same byte rules).
3. A Gist link with one accepted file loads it; with several, the dialog lists the accepted ones and loads the one chosen, preselecting the `#file-…` match; with none, it says what the Gist holds. A Gist costs one request.
4. In Edda, a repository link or a `/tree/…` link loads that directory's README when its name is Markdown or text; in the other three editors such a link is refused with "paste a link to a file" and costs no request.
5. A link of the wrong type is refused before any request, naming what the editor opens.
6. A branch name containing slashes imports (up to three path segments in the ref); a `main` or tag link costs one request; a ref needing more than three segments is refused with that reason.
7. A `.json` file that is not valid strict JSON but is valid JSONC opens in Runestone as JSONC with the one notice, through the picker, a drop and a URL alike; a valid strict `.json` stays JSON; a `.jsonc` stays JSONC; `.jsonl` opens as JSONL.
8. A file over the editor's cap is refused with the picker's cap message, and where the browser exposes the response as a stream the download is cut off once it passes the cap.
9. Every failure (not found, rate-limited with its reset time, too large, timeout, network, other) shows its own message in the dialog, leaves the dialog open and the editor's buffer unchanged, and is logged without the link, owner, repository or path.
10. The dialog shows how many GitHub requests remain after a call when GitHub exposes the figure, and always shows the line saying the browser contacts GitHub directly and what GitHub sees.
11. `…/runestone?from=<github-url>` (and `/edda`, `/groot`, `/atlas`) opens the dialog prefilled with that link and requests nothing; the parameter is removed from the address; Back does not reopen it; a saved document's route ignores it. Copy link produces a link that does the same.
12. Opening a `?from=` link, and loading any page, never calls GitHub; a request happens only after Load.
13. The feature works unchanged in the standalone build with no hub, and `./bifrost build --standalone` passes `check-standalone`.
14. No request is sent with `Authorization`, cookies, a referrer or any header that forces a preflight on a `GET`, and no Bifrost server route is involved.
15. Runestone's marketing description no longer claims nothing leaves the browser, and the guides, `docs/github-import.md` and the README describe the feature and its limits.
16. The toolbar of each editor stays usable at 375, 390×664, 768 and 1280 px in Chromium (CI) and WebKit (by hand, `./bifrost test e2e webkit`), and the dialog passes axe's `color-contrast` in all nine themes.
17. `request.ts` is the shared client as specified, and PLAN-46 can reuse it without editing it.
18. The first-load bundle budget is unchanged (the feature lives in the four lazy editor chunks), `npm audit` reports 0 vulnerabilities, and no dependency is added.

## Test checklist

### Unit

- [ ] `request.ts`: every error kind, rate parsing, the byte cap on a never-ending stream, timeout, caller abort, `POST`, init fields and absent headers, `decodeUtf8` parity with `File.text()`.
- [ ] `url.ts`: the table of cases below; hostile inputs (`..`, `%2e%2e`, userinfo, a port, a look-alike host such as `github.com.evil.example`, an owner with a space, an empty segment, a very long path).
- [ ] `import.ts`: request counts per link shape, the split walk stopping on a non-404, the extension test before any request, README names, Gist filtering, preselect and truncation, `loadGistEntry` for a whole, a truncated and a non-importable entry, the cap on every path.
- [ ] `importFormat.ts`: every row of the rule, and that the second parse runs only when the strict parse fails.
- [ ] A test that builds the real request strings and runs `check-standalone`'s needles and `no-unversioned-api`'s pattern over them.

The table of link cases (`url.test.ts`): `github.com/o/r/blob/main/a.json`; `…/blob/release/1.90/src/a.json`; `…/blob/<40-hex>/a.json`; `…/raw/main/a.json`; `…/blob/main/a.json?plain=1#L10-L20`; `raw.githubusercontent.com/o/r/main/a.json`; `…/refs/heads/main/a.json`; `github.com/o/r`; `…/tree/main`; `…/tree/main/docs`; `gist.github.com/u/<id>`; `gist.github.com/<id>`; `gist.github.com/u/<id>/<sha>`; `gist.github.com/u/<id>#file-a-json`; `gist.githubusercontent.com/u/<id>/raw/<sha>/a.json`; each with and without `https://`, with `http://` and with `www.`.

### Component

- [ ] `ImportFromUrl.test.tsx` as listed in the tasks.
- [ ] Each editor's page test: From URL through the funnel, `?from=` prefill with no request, a saved route ignoring it.

### End to end (GitHub stubbed; CI never reaches it)

- [ ] `github-import.spec.ts` and the standalone additions as listed in the tasks, in Chromium desktop and mobile (CI), and on WebKit by hand (`./bifrost test e2e webkit`) before the release.

### Live-verify and manual

- [ ] The spike's six answers recorded in the PR body, from a real network.
- [ ] A real import of a public `package.json`, a commented `tsconfig.json`, a Gist and a README, from the built hub and the built standalone site (the one place the real API is touched, by a person, once).
- [ ] The toolbar at 375, 390×664, 768, 1280 and axe `color-contrast` with the dialog open in all nine themes; screenshots in the PR.

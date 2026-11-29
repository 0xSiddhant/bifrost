# PLAN-46 — Edda: see the document as GitHub renders it, and GitHub callouts everywhere

## Goal

Add a **GitHub** surface to Edda's preview pane. A visitor writing a README switches the pane from Bifrost's live preview to GitHub's, presses **Render with GitHub**, and sees the document as GitHub's own Markdown API renders it, in GitHub's own look, so a table, a task list or a callout is checked against the engine that will actually show it. The render is **on demand only**: it sends the document text to GitHub, and GitHub's anonymous limit is 60 requests an hour per IP, so nothing is ever rendered because of typing, switching or opening a page. Bifrost's own renderer also learns GitHub's five callouts (`> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`), which it renders as plain blockquotes today, so the live preview, the share page, the exports, the file preview and Saga's slides stop disagreeing with GitHub on the one construct everybody notices. The name is literal ("GitHub preview"); no lore name is invented.

## Gate

No gate: independent of PLAN-45 and PLAN-47 (owner, 2026-11-28). Single PR. It shares `core/github/request.ts` and the e2e GitHub stub with PLAN-45; whichever of the two lands first creates each exactly as "The shared client" and "The shared e2e stub" below specify, and the other reuses them unchanged.

## Verified against the codebase, not assumed

Re-verified 2026-11-29 against `develop` at `e2e1ff8`, after PLAN-43 and PLAN-44 merged; the Markdown core, `MarkdownPreview` and the symbols below are unchanged by them.

- **Edda already renders on demand for large documents.** `EddaPage.tsx` holds `html`, `renderedRef` and `renderNow(src)`; `manualMode` (a pinned flag, or a document over `EDDA_LIVE_PREVIEW_MAX_KB`, 300 by default) switches off the live effect, and `previewStale = manualMode && previewVisible && text !== renderedRef.current` shows an `edda-preview-notice` bar with a **Refresh preview** button inside `edda-preview-wrap`. The GitHub surface reuses that idiom (a stale notice and a render button) instead of inventing one. The single-column (phone) layout toggles Edit/Preview with `pane`; the preview wrap is where the new switch goes in both layouts.
- **One renderer, six mounts.** `renderMarkdown` (`core/markdown/render.ts`: `marked` 18 with `gfm: true`, highlight.js, heading ids, `DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'id'] })`) is called by `EddaPage`, `EddaPreviewPage`, `exportHtml.ts`, `features/previews/viewers.tsx`, `core/guide/GuidePanel.tsx` and `features/saga/SlideView.tsx`. Three of them mount it through `core/ui/MarkdownPreview` (`.md-preview`); Saga's slide body and the file-preview modal write their own `<div>` (`md-preview saga-slide__body`, `preview-markdown`); the export carries its own `<style>`, built from a `TOKENS` list that holds no `--ok`, `--warn`, `--danger` or `--accent-2`. A change to `buildMarked` reaches all six; its styles must reach all four surface shapes.
- **There is no callout support anywhere.** The renderer overrides only `heading` and `code`; `blockquote` is marked's default, and a grep of `core/markdown` for `[!NOTE]`, `alert` or `markdown-alert` finds only a sanitizer test.
- **The status tokens exist.** `tokens.css` defines `--ok`, `--warn`, `--danger`, `--accent`, `--accent-2` and the soft tints `--accent-soft` and `--danger-soft`; every theme overrides them. Themes carry a `mode` (`dark`|`light`, `docs/THEME-SPEC.md`), which the engine writes to `document.documentElement.style.colorScheme`; `core/markdown/useMermaid.ts` already observes `<html data-theme>` with a `MutationObserver` to redraw on a theme change, the precedent for following the theme.
- **The sanitizer is the default DOMPurify profile**, and PLAN-20 found that DOMPurify's SVG profile *keeps* a `<style>` inside an `<svg>` (a CSS-injection route its plan had assumed closed). Markup that arrives from a network and was not written by the visitor therefore gets a **stricter** profile than `renderMarkdown`'s, with `svg` and `style` forbidden outright.
- **Existing passes.** `useMermaidDiagrams` swaps `pre.mermaid-src` placeholders for SVG; `attachCodeCopyButtons` adds a button to a `<pre>` whose first child is a `<code>` (GitHub's highlighted blocks are `<div class="highlight"><pre>` with spans and no `<code>`, so the two disagree on which blocks get one). The outline jump is `previewRef.current.querySelector('#<slug>')`.
- **The e2e net blocks every external request**, as PLAN-45 records: a context-level guard aborts it as an `external` violation, and a page-level route runs first. Every journey here stubs GitHub with page routes, and an unstubbed call still fails the test.
- **Nothing blocks the call.** No CSP is set by the web host, nginx or the client HTML (decisions.md, PLAN-45). The Edda cap is `EDDA_MAX_DOC_KB=2048`, **above** GitHub's documented 400 KB limit for the Markdown endpoints, so a valid Edda document can be too big to render.
- **What GitHub documents** ([REST: Markdown](https://docs.github.com/en/rest/markdown/markdown), read 2026-11-28; none of it could be called from this session): `POST /markdown` takes JSON (`text`, `mode`, `context`), `mode` is `markdown` (the default, "plain Markdown, just like README.md files") or `gfm` (comment style); `POST /markdown/raw` takes the Markdown as `text/plain` or `text/x-markdown`, and its page says "GitHub Flavored Markdown is not supported" in raw mode with a 400 KB limit. GitHub's UI documentation says issues and pull requests break lines automatically while `.md` files need an explicit break. What "not supported" means for tables, task lists and callouts through the raw endpoint is **not stated** and is the spike's first question.

## Scope

**In:**

- A **Bifrost | GitHub** switch in Edda's preview wrap (both layouts, unsaved and saved documents), the GitHub surface (a render button, a stale notice, the disclosure, the remaining budget, the rendered HTML), and its state hook.
- `core/markdown/githubHtml.ts`: the strict sanitizer and the few transformations GitHub's HTML needs (Mermaid blocks, in-page links, link and image attributes, task checkboxes).
- GitHub's look: GitHub's MIT-licensed markdown stylesheet vendored into a lazy chunk, its light and dark palettes keyed to the theme's `mode`.
- GitHub's five callouts in `renderMarkdown`, their styles on every surface that shows rendered Markdown (including the export and print), the Markdown guide, and fixtures recorded from the real API that pin the local output to GitHub's structure.
- `core/theme`'s mode as a hook the pane can follow, `MarkdownPreview`'s surface option, the shared client and stub (if absent), docs, tests, a journey in both builds.

**Out:**

- GitHub's rendering on the public share page (`/edda/preview/:slug`), the HTML/PDF export, Saga or the file-preview modal. Those keep the local renderer, which now has callouts.
- Comment style (`gfm` mode), a repository `context` (so `#123`, `@user` and relative links are not resolved), and a README/comment switch.
- Math (`$…$`) and anything else GitHub's own pages draw with client-side JavaScript; the pane says what it is (below).
- Rendering automatically, on a timer, on typing, on switching or on opening a page, and remembering any consent in storage.
- Storing GitHub's HTML, or logging it or the document text: the render lives in the page's memory until the visitor leaves, never in a draft, a save or a log. (The document itself is saved and drafted exactly as before.)
- Octicon icons in the local callouts, and callouts nested inside lists or other blockquotes unless the spike shows GitHub renders them.
- Other editors, other Markdown consumers, and any server change.

## Decisions & reasoning

### The render is on demand, and the click is the consent

Switching to **GitHub** shows an empty surface with a button, the disclosure ("Sends this document's text to GitHub's Markdown API. GitHub sees your IP address and the text. Nothing is stored by Bifrost.") and, once known, the remaining budget. A request happens only when **Render with GitHub** is pressed. After a render the surface keeps the HTML in memory; editing the text marks it stale ("Edited since this render") with a **Render again** button, exactly the idiom `previewStale` already has. Switching back and forth costs nothing. No consent flag is stored: the disclosure is always on the surface and the button is the action, so there is no state to remember, to leak or to get wrong (and `rules/coding.md` allows no new `localStorage` class). While the GitHub surface is showing, Bifrost's live render is paused and runs once when the visitor switches back, so no work is done for a pane nobody sees.

### README style, through the raw endpoint; the JSON endpoint is the stated fallback

The owner chose README style: `markdown` mode, how a `.md` file renders on github.com. The primary request is `POST /markdown/raw` with `Content-Type: text/plain; charset=utf-8`, which is CORS-safelisted, so the browser sends **no preflight**, and the Markdown travels as it is, with no JSON escaping. ⚠️ The raw page says GitHub Flavored Markdown "is not supported" in that mode. Whether that means no tables, task lists or callouts (which would make the endpoint useless for this) or only no `gfm` comment mode and no `context` is exactly what GitHub's page does not say, so the spike renders a corpus through it first. If the raw endpoint does not render GFM, the request becomes `POST /markdown` with JSON `{ "text": …, "mode": "markdown" }`: the same README style, one preflight more (the `Content-Type: application/json` is not safelisted), and the shared client already carries the body option for it. Nothing else in the plan changes between the two. If neither is callable from a browser, the plan stops at the spike and tells the owner rather than shipping a button that cannot work.

### A document over 400 KB is refused before it is sent

GitHub documents 400 KB for the endpoints; Edda allows 2048 KB. The surface measures the live text's UTF-8 bytes and, over 400 KB, says "GitHub renders at most 400 KB; this document is 612 KB" and sends nothing. The response is bounded too (`maxBytes` 6 MB): a render that large would freeze the pane, so it fails as "too large to show" instead.

### Markup from a network gets a stricter sanitizer than the visitor's own

`renderMarkdown` sanitizes text the visitor wrote or saved; GitHub's HTML is data from a network, shown on an origin that holds saved documents, so `prepareGithubHtml(html)` uses a **default-deny** profile: DOMPurify with `FORBID_TAGS: ['style', 'svg', 'math', 'form', 'iframe', 'object', 'embed']` and `FORBID_ATTR: ['style']`, no `USE_PROFILES` (so PLAN-20's SVG-keeps-`<style>` finding cannot apply: there is no SVG), and `ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i`. That last rule is also what makes a **relative** link or image inert: with no repository `context` GitHub leaves them relative, and resolved against Bifrost's own origin they would request a path on Bifrost's server for a file that was never there, so they are removed instead and the surface says relative links and images are not resolved. Hooks then:

- keep an `<input>` only if it is `type="checkbox"`, and force it `disabled` (GitHub's task lists);
- give every external `<a>` `target="_blank"` and `rel="noopener noreferrer"`, and every `<img>` `loading="lazy"` and `referrerpolicy="no-referrer"` (images arrive as `camo.githubusercontent.com` URLs and are loaded by the visitor's browser, which the surface's disclosure also says);
- turn `<pre lang="mermaid"><code>…</code></pre>` into `<pre class="mermaid-src">` carrying the source as text, so Edda's existing diagram pass draws it (GitHub draws it with its own script);
- leave custom elements GitHub adds (`<g-emoji>`, `<math-renderer>`) to be unwrapped by DOMPurify's default, which keeps their text.

A unit test feeds it hostile HTML (script, handlers, `javascript:` and `data:` URLs, `<style>`, SVG with `<style>`, a form with an action, an iframe) and GitHub's real output from the recorded corpus. If the spike shows GitHub's output needs something this profile removes, the profile is widened by that one thing and the test records why.

### GitHub's own look, vendored and lazy; a deliberate exception to tokens-only

The owner chose GitHub's look: the point of the pane is to see how the document will look on GitHub. The stylesheet is GitHub's MIT-licensed `github-markdown-css`, **vendored** (one file under `features/edda/`, its header recording the package, version, licence and the edits below) rather than added as a dependency, so no package enters the audit and the file cannot change under a lockfile bump. Two edits: its light and dark palette blocks, which the package keys to `prefers-color-scheme` in the version this plan was written against (the first task checks the version chosen; a different keying gets the same re-keying), are re-keyed to `.gh-scheme-light` and `.gh-scheme-dark` (the pane follows the **theme's** `mode`, not the operating system's, so a dark theme on a light OS still gets GitHub's dark palette), and a unit test fails the build if any `prefers-color-scheme` or unscoped top-level selector remains. The sheet loads only with the GitHub surface: the surface is a `lazy()` component behind `core/ui/ChunkBoundary` with `withChunkTimeout`, importing its stylesheet itself (PLAN-41), so Edda's own chunk and the first load do not grow. The exception to `rules/coding.md`'s "tokens only" is bounded to the `.markdown-body` box: GitHub's palette is the product there, and everything around it (the frame, the notices, the buttons) uses tokens. The pane sets its own background from GitHub's palette, so contrast is GitHub's own and does not depend on the active Bifrost theme; an axe `color-contrast` run over all nine themes proves it.

### Callouts in the one renderer, styled on every surface

`buildMarked` gets a `blockquote` renderer that returns `false` for everything that is not a callout, which marked documents as "use the default renderer", so an ordinary quote's HTML does not change by a byte (a test renders the repository's existing Markdown fixtures before and after to prove it; the first task confirms the fall-back on the installed `marked`). A **top-level** blockquote whose first line is exactly `[!TYPE]` (`NOTE`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`, any case, trailing spaces allowed) becomes GitHub's structure, class names included:

```html
<div class="markdown-alert markdown-alert-note"><p class="markdown-alert-title">Note</p>…the quote's body…</div>
```

Anything else stays a blockquote: an unknown type, text after the marker on its line, a marker that is not first. Using GitHub's own class names means one set of rules describes the local output and the structure the recorded fixtures pin. The local callout has **no icon**: GitHub's is an inline `<svg>`, which the sanitizer path (and the export) would have to carry, and the tone and the title say what the icon says. Its colours are tokens, with text never in a status colour: a 4px left border in the tone (`--accent` for Note, `--ok` for Tip, `--accent-2` for Important, `--warn` for Warning, `--danger` for Caution), a tint of the same colour (`color-mix()` over a plain `--surface-2` fallback for browsers without it), and the title in `--text`, so a theme's `--ok` or `--warn` never has to pass the text-contrast floor. The rules live in `core/markdown/alerts.css`, imported by `core/markdown/render.ts`: every consumer already imports that module, so none can forget it, and it stays out of the first load (the bundle budget already fails the build if `marked` reaches the entry chunk). The export carries the same rules in its own `<style>` (and the five tokens they need are added to its `TOKENS` list), with `break-inside: avoid` in print.

⚠️ Two renderers now produce callouts, so they are pinned together: the spike's corpus is rendered by the real API once, and its alert output is recorded as fixtures; a unit test asserts the local renderer's alerts equal them after normalizing what is deliberately different (the icon `<svg>`, `dir="auto"`, whitespace). The fixtures are the only recorded GitHub output in the repository, and the test says so.

### In-page links and the outline in the GitHub surface

GitHub's heading anchors and fragment links do not use Bifrost's ids (the API prefixes them, which the spike confirms), so a fragment link would do nothing. The surface intercepts a click on `a[href^="#"]`, finds the element whose id is the fragment or the fragment prefixed as GitHub does, and scrolls to it; with none, it does nothing silently. The outline's jump in the GitHub surface goes by **position**: the n-th outline entry is the n-th `h1`–`h6` of the rendered HTML when the two counts agree, else by text, else no jump (the surface is a different engine and the counts can differ for headings GitHub treats otherwise).

### What the pane says it is

Above the HTML the surface says "Rendered by GitHub's Markdown API. github.com adds math, diagrams and mentions with scripts of its own, so a page there can differ. Relative links and images are not resolved." It never says "exactly like GitHub". Math is not rendered (it is not in the local renderer either); a Mermaid block is drawn by Edda's pass, not GitHub's.

### Failures, logs and the shared client

Every `GithubError` kind shows its own words from the client (rate-limited with the reset time, network, timeout, other); a refusal for size is Edda's. The stale HTML is kept after a failed re-render so the visitor does not lose what they had. A failure is logged through `core/log.ts` with `{ kind, status }`; **the document text and GitHub's HTML are never logged**. `core/github/request.ts` is specified below, verbatim from PLAN-45.

### The shared client: specified in PLAN-45, created by whichever plan lands first

The contract below is PLAN-45's, repeated word for word, because the gates are independent and no plan can own the file. Whichever of 45 and 46 lands first creates `client/src/core/github/request.ts` and its test exactly as written; the other finds it and reuses it unchanged. Each plan's task list says "create if absent"; neither edits an existing copy. This plan is the one that calls `POST` with a `body` (PLAN-45 only calls `GET`) and uses `maxBytes` on a response it does not trust.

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

### The shared e2e stub: specified in PLAN-45, created by whichever plan lands first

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

A spike runs in headless Chromium and WebKit from a page on a foreign origin against the real, anonymous API, from a network whose IP is not this session's (the owner runs it if the implementer cannot), and the result goes in the PR body. It answers seven things:

1. **CORS.** `POST /markdown/raw` with `text/plain; charset=utf-8` is not preflighted, the POST response carries `Access-Control-Allow-Origin`, and `X-RateLimit-*` is readable. *If a preflight is required or the response is unreadable:* the JSON endpoint is tried; *if no endpoint is callable from a browser:* the plan stops and the owner decides.
2. **GFM through the raw endpoint.** A corpus (table, task list, strikethrough, autolink, footnote, callout, `<details>`, a fenced block with a language, an emoji shortcode, two lines in one paragraph, math, a Mermaid fence) rendered through `/markdown/raw` and through `POST /markdown` with `mode: "markdown"`. *If raw lacks GFM:* the primary request is the JSON endpoint (above). *If the two differ in other ways:* the plan names which one the surface uses and why.
3. **The output.** Callout markup, the heading-anchor id format, the highlight classes, `<g-emoji>`, the Mermaid and math shapes, how a two-line paragraph breaks. *Anything the strict sanitizer removes that the output needs* widens the profile by that one item; *a different callout structure* changes the local renderer's output to match, since the fixtures are recorded from it.
4. **The limit.** What is answered for text over 400 KB, and whether the same limit applies to both endpoints. *If it differs:* the refusal threshold follows the endpoint in use.
5. **The budget.** That a render decreases the remaining count, and what the POST response's `X-RateLimit-*` says. *If renders are not metered:* the budget line is dropped from the surface.
6. **Callout rules.** Case-insensitivity, text after the marker, a marker that is not first, an unknown type, an empty body, a callout inside a list and inside another blockquote. *The local renderer follows GitHub's answer for each*, including a nested callout if GitHub renders one.
7. **The sanitized output of the whole corpus** compared with the unsanitized: what the strict profile drops. *No design change either way:* it is recorded in the test so a later change to the profile is deliberate, and anything GitHub's real output needs that the profile removes is handled as item 3 says.

## API contracts

None on Bifrost's API: no route, no `server/openapi.json` change, no database change. The one external call:

| Method & path (on `https://api.github.com`) | Purpose | Notes |
| --- | --- | --- |
| `POST /markdown/raw` | Render the document's Markdown as GitHub does for a `.md` file | `Content-Type: text/plain; charset=utf-8` (no preflight); at most 400 KB; response bounded at 6 MB. Fallback after the spike: `POST /markdown` with JSON `{ text, mode: "markdown" }` |

## Task checklist

- [ ] **Spike first**
  - [ ] Run the seven-point spike above; record the answers and any resulting change to this plan in the PR body. Stop and report if no endpoint is callable.
  - [ ] Record the corpus's real API output as fixtures under `client/src/core/markdown/__fixtures__/github/` (Markdown and HTML pairs), with a README saying they are recorded GitHub output and which tests read them.
- [ ] **The shared client and stub** (create each only if absent, exactly as specified; reuse otherwise)
  - [ ] `client/src/core/github/request.ts` and `request.test.ts` as PLAN-45 lists.
  - [ ] `e2e/support/github-stub.ts` as specified, with its own unit test of the reply defaults, the preflight answer and `assertNoUnhandled`.
- [ ] **Local callouts**
  - [ ] `core/markdown/alerts.ts`: the type table (marker, class, title) and the detection rule; `render.ts`'s `blockquote` renderer calls it. Same file, same sanitizer: `class` is kept by the default profile.
  - [ ] `core/markdown/alerts.css` (tokens only; `color-mix()` over a plain fallback; title in `--text`; print `break-inside: avoid`), imported by `render.ts`. The Saga slide body and the file-preview modal show it with no change of their own; check both.
  - [ ] `exportHtml.ts`: the same rules in its `<style>`, and `--ok`, `--warn`, `--danger`, `--accent-2` added to `TOKENS`.
  - [ ] Tests: each type, any-case markers, trailing spaces, the refused shapes (unknown type, text after the marker, marker not first), an empty body, a callout containing a list, a code fence and a table, escaping of the body, the fixtures comparison, `hasMermaid` and `outline`/`stats` unaffected, and a render with no callouts byte-identical to before.
  - [ ] `client/src/assets/guides/markdown.md`: the five callouts under "GFM extras", and one line saying they render in Edda's preview, exports and Saga.
- [ ] **GitHub HTML**
  - [ ] `core/markdown/githubHtml.ts`: `prepareGithubHtml(html)` with the strict profile and the four hooks above; export it from `core/markdown/index.ts`.
  - [ ] `githubHtml.test.ts`: the hostile corpus, GitHub's recorded output (the table, task list, details, highlight, emoji, Mermaid and anchor cases), the Mermaid conversion, the checkbox rule, link and image attributes, the URL rule (`javascript:`, `data:` and relative values removed; `https:`, `mailto:` and `#` kept), and that no `<svg>` or `<style>` survives.
- [ ] **Theme mode**
  - [ ] `core/theme/useThemeMode.ts`: the active theme's `mode`, following `<html data-theme>` the way `useMermaid` does; unit-tested with a theme switch.
- [ ] **The surface**
  - [ ] Vendor `github-markdown-css` (pinned version, MIT header, the two palette edits) as `features/edda/github-markdown.css`; a test fails on any `prefers-color-scheme` or any top-level selector outside `.markdown-body` and the two scheme classes.
  - [ ] `core/ui/MarkdownPreview.tsx`: a `surface?: 'bifrost' | 'github'` prop; `github` swaps the root class to `markdown-body gh-scheme-<mode>`, keeps the Mermaid pass and turns the code-copy pass off (GitHub's blocks are not all `pre > code`, and the surface previews GitHub's output as it is).
  - [ ] `features/edda/useGithubRender.ts`: state (`idle` | `loading` | `ready` | `error`), the rendered text, the HTML, the `RateInfo`; `render(text)` is given the **live buffer** (`textRef.current` at the click), never the 300 ms-debounced copy, and compares staleness against that same buffer; it checks the 400 KB limit, calls `githubRequest`, decodes, runs `prepareGithubHtml`, and keeps the previous HTML on failure. Aborts an in-flight render on unmount or a second press.
  - [ ] `features/edda/GithubPreview.tsx` (lazy, `ChunkBoundary`, `withChunkTimeout`, imports `github-markdown.css`): the disclosure, the budget line, the render and stale controls, the "what this is" line, the rendered HTML, the fragment-link handler.
  - [ ] `EddaPage.tsx` and `edda.css`: the Bifrost | GitHub switch in `edda-preview-wrap` (both layouts), the live render paused while the GitHub surface shows, the outline jump by position, the surface kept across a pane toggle and reset on leaving the page. Check the toolbar and pane at 375, 390×664, 768 and 1280 px.
  - [ ] Page and component tests: no request on switching or typing, one request on Render, stale after an edit, the over-limit refusal, a failure keeping the old HTML, the rate-limited message with its reset time, theme `mode` selecting the palette class, Esc/Tab order of the new controls.
- [ ] **Docs**
  - [ ] `docs/github-preview.md`: what is sent, what GitHub sees, the limits (60 an hour, 400 KB), the callout syntax, what differs from github.com. `README.md`'s Edda line. The Markdown guide (above).
  - [ ] At implementation: `context/architecture.md` (the GitHub surface, the stricter sanitizer, the callouts) and `tech-stack.md` (a row: vendored GitHub markdown CSS, MIT, no dependency); then, as `rules/git.md` says, mark the plan `done` in `memory/progress.md`, remove its row from `plans/README.md`, delete this file, and add `decisions.md` lines for any deviation.
- [ ] **End to end**
  - [ ] `e2e/browser/edda-github-preview.spec.ts` declaring `routes('/edda')`: switching surfaces makes no request; Render makes exactly one; an edit makes the render stale and Render again makes a second; a callout renders locally with no GitHub call; a document over 400 KB is refused with no request; a rate limit shows its reset time; an unstubbed call fails the guard; the pane's palette follows a light and a dark theme.
  - [ ] `e2e/standalone/standalone.spec.ts`: the same render from the standalone build.

## Acceptance criteria

1. Edda's preview wrap has a **Bifrost | GitHub** switch in the split and the single-column layout, on the unsaved and the saved-document route, and Bifrost's live preview behaves as before when it is selected.
2. Switching surfaces, typing, opening Edda and loading a saved document never call GitHub; one press of **Render with GitHub** makes exactly one request.
3. A rendered document is shown in GitHub's own look, in GitHub's light palette on a light theme and its dark palette on a dark theme, following a theme change without a reload.
4. After an edit the render is marked stale and **Render again** re-renders it; a failed render keeps the previous HTML on screen and says why.
5. A document over 400 KB (or the limit the spike finds) is refused before sending, naming its size; a response over 6 MB fails as too large to show.
6. The surface always states that the text is sent to GitHub and what GitHub sees, shows the remaining budget when GitHub exposes it, and says it is GitHub's API rendering, not github.com.
7. GitHub's HTML is sanitized with the strict profile: no `<script>`, `<style>`, `<svg>`, form, iframe or event handler survives; a link or image URL is kept only if it is `http:`, `https:`, `mailto:` or a fragment, so a relative link or image (which cannot resolve without a repository) is inert and the surface says so; checkboxes are disabled; external links open in a new tab with `noopener noreferrer`; images do not send a referrer.
8. A Mermaid block in the GitHub render is drawn by Edda's diagram pass; a fragment link and the outline jump work in the GitHub surface.
9. `> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING` and `CAUTION` render as callouts in Edda's live preview, the share page, the HTML and PDF export, the file preview and Saga's slides; a quote that is not exactly a callout stays a blockquote; a document with no callouts renders byte-for-byte as before.
10. The local callout structure equals GitHub's recorded structure, after the stated normalisation, for every fixture.
11. The vendored stylesheet carries its source, version and licence, has no `prefers-color-scheme` rule, and leaks no rule outside `.markdown-body` and the two scheme classes; it loads only with the GitHub surface.
12. GitHub's HTML is never stored in a draft or a save, and neither it nor the document text is ever logged; the text leaves the browser only in the one render request; a failure is logged with its kind and status only.
13. The feature works unchanged in the standalone build with no hub, and `./bifrost build --standalone` passes `check-standalone`.
14. `client/src/core/github/request.ts` and `e2e/support/github-stub.ts` are the shared ones, byte-identical to PLAN-45's contract whichever plan created them.
15. The toolbar and panes stay usable at 375, 390×664, 768 and 1280 px in Chromium (CI) and WebKit (by hand, `./bifrost test e2e webkit`), and axe's `color-contrast` passes over the GitHub surface and the local callouts in all nine themes.
16. The first-load bundle and CSS budgets are unchanged, `npm audit` reports 0 vulnerabilities, and no dependency is added.

## Test checklist

### Unit

- [ ] `alerts` and `render`: every row of the callout rule, the refused shapes, the fixtures comparison, no change to documents without callouts.
- [ ] `githubHtml`: the hostile corpus, the recorded corpus, each hook, no `<svg>` or `<style>` anywhere in the result.
- [ ] `request.ts` (if created here) as PLAN-45 lists, including a `POST` body and the response cap; `useThemeMode`; the vendored stylesheet's shape.
- [ ] `useGithubRender`: the size limit, the request made, the previous HTML kept on failure, abort on a second press.

### Component

- [ ] `GithubPreview` and `EddaPage`: the behaviours in the task list; the outline jump by position; the fragment-link handler.
- [ ] `MarkdownPreview`'s `surface` option: root class, Mermaid pass on, copy pass off.

### End to end (GitHub stubbed; CI never reaches it)

- [ ] `edda-github-preview.spec.ts` and the standalone case, in Chromium desktop and mobile (CI) and on WebKit by hand (`./bifrost test e2e webkit`) before the release; the export carries callout styles (`exportHtml.test.ts` and one journey download).

### Live-verify and manual

- [ ] The spike's seven answers in the PR body, from a real network.
- [ ] A real render of a README with a table, a task list, a callout and a Mermaid block from the built hub and the built standalone site, in a dark and a light theme.
- [ ] axe `color-contrast` in all nine themes over the GitHub surface and the callouts; screenshots in the PR. No Lighthouse run: nothing is added to the first load, which the bundle budgets enforce.

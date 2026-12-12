# GitHub preview and callouts

Edda's preview pane has a **Bifrost | GitHub** switch. **Bifrost** is the live
preview it always had. **GitHub** shows the document as GitHub's own Markdown
API renders it, in GitHub's own look, so a table, a task list or a callout can
be checked against the engine that will show it. It works the same on the hub
and on the standalone site: the visitor's browser asks GitHub directly, and
Bifrost's server takes no part.

Bifrost's own renderer also draws GitHub's five callouts (below), so the live
preview, the share page, the HTML and PDF exports, the file preview and Saga's
slides agree with GitHub on them.

## What is sent, and when

Nothing, until **Render with GitHub** is pressed. Switching to the GitHub
surface, typing, opening Edda and loading a saved document never send anything.
A press sends the editor's text as it is at that moment, once:

```
POST https://api.github.com/markdown
Content-Type: application/json

{ "text": "<the document>", "mode": "gfm" }
```

The JSON body makes the browser send a CORS preflight (`OPTIONS`) first; GitHub
does not count it. After an edit the surface says "Edited since this render"
and **Render again** sends the new text. Switching back and forth costs nothing:
the render stays in the page's memory until the visitor leaves Edda or opens
another document. It is never stored in a draft or a save, and neither it nor
the text is ever logged; a failure is logged as its kind and status only
(`github render failed: rate-limited (403)`).

## What GitHub sees

The visitor's IP address, their browser's `User-Agent` and language, the page's
origin (CORS sends it), and the document's text. No cookies
(`credentials: 'omit'`) and no referrer (`referrerPolicy: 'no-referrer'`).
Images in the render come back as `camo.githubusercontent.com` addresses, GitHub's
image proxy, and the visitor's browser loads them from there. The surface says
all of this beside the button, always, so there is no consent to remember.

## The limits

- **60 requests an hour, per network.** GitHub counts anonymous requests by IP
  address, so every device behind one router shares the budget with each other
  and with From URL (`docs/github-import.md`). Each render costs one, a refused
  one included; the pane's header shows what is left and when it resets
  ("59 of 60 GitHub requests left · resets 17:05").
- **400 KB.** GitHub renders at most 409,600 bytes of text; one more is refused
  with a `403` that still costs a request. Edda allows documents up to 2 MB, so
  the surface measures the request body (the JSON-escaped text) before sending
  and refuses anything over 400 KB, naming its size, without spending anything.
  A render over 6 MB is refused as too large to show.

## What differs from github.com

GitHub's API has no mode that renders a document exactly as github.com shows a
`.md` file. Its README mode (`markdown`, and the raw endpoint, which renders the
same) leaves task lists and callouts as plain text (`[ ] task`, `[!NOTE]`),
though github.com draws both in a README. So the surface uses comment mode
(`gfm`), which draws them, with two differences the surface states:

- **A single line break inside a paragraph shows as a break.** A `.md` file on
  github.com joins those lines into one paragraph.
- **Headings carry no anchors.** In-page links (`[Usage](#usage)`) and the
  outline still find their heading: by GitHub's slug of the heading's text, and
  the outline by position, then by text.

And, in either mode:

- **Relative links and images are not resolved.** With no repository to resolve
  them against they would point at Bifrost's own server, so they are removed.
- **Math is not drawn** (github.com draws it with a script of its own), and a
  Mermaid block is drawn by Edda's own diagram pass, not by GitHub's.
- `#123` and `@user` are not linked: no repository context is sent.

## Safety

GitHub's HTML is data from a network shown on an origin that holds saved
documents, so it gets a stricter sanitizer than the visitor's own Markdown
(`core/markdown/githubHtml.ts`): no `<script>`, `<style>`, `<svg>`, `<math>`,
form, iframe, object, embed or event handler survives, a URL survives only as
`http:`, `https:`, `mailto:` or a `#fragment`, task checkboxes are disabled,
external links open in a new tab with `noopener noreferrer`, and images send no
referrer.

GitHub's look is GitHub's MIT-licensed `github-markdown-css`, vendored in
`client/src/features/edda/github-markdown.css` with its palettes keyed to the
Bifrost theme's mode (a dark theme gets GitHub's dark palette whatever the
operating system prefers). It loads only with the GitHub surface.

## Callouts

A blockquote whose first line is exactly one of these markers becomes a titled
callout, on GitHub and in Bifrost:

```md
> [!NOTE]
> Useful information.

> [!TIP]
> [!IMPORTANT]
> [!WARNING]
> [!CAUTION]
```

The marker takes any case and may be followed by spaces, but must be alone on
the first line, and the quote must hold something after it. Text after the
marker on its line, a marker that is not first, an unknown type, a marker with
nothing after it, and a callout inside a list or another quote all stay plain
quotes. These are GitHub's rules as its API answered for each case; the
answers are recorded in `client/src/core/markdown/__fixtures__/github/`, and a
test holds Bifrost's renderer to them. Bifrost's callouts draw their tone as a
border and a faint tint in the theme's own colours, and have no icon.

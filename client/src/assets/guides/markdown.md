# Markdown — a quick recap

Markdown is a lightweight syntax for formatting plain text that still reads naturally unformatted. Edda (and this very guide) renders the GitHub-Flavored dialect — the version most people mean today when they say "Markdown."

## The core syntax

- **Headings**: `#` through `######` for six levels.
- **Emphasis**: `*italic*` or `_italic_`, `**bold**`.
- **Lists**: `-`, `*`, or `+` for bullets; `1.` for ordered — the actual numbers don't have to be sequential, Markdown renumbers them.
- **Links**: `[text](url)`. **Images**: same syntax with a `!` in front — `![alt text](url)`.
- **Inline code**: single backticks, `` `like this` ``. **Code blocks**: triple backticks, with an optional language tag right after the opening fence for syntax highlighting.
- **Blockquotes**: a `>` at the start of a line.
- **Tables** (a GitHub extension, not original Markdown): pipes for columns, a `---` separator row under the header.

## GFM extras beyond the core syntax

- **Task lists**: `- [ ]` for an open item, `- [x]` for a checked one — renders as an actual checkbox, not just literal brackets.
- **Strikethrough**: `~~like this~~`.
- **Autolinks**: a bare URL or `<user@example.com>` often renders as a clickable link with no `[text](url)` wrapper needed.
- **Reference-style links** separate the link from its target: `[Bifrost][repo]` in the text, and `[repo]: https://example.com` anywhere else in the document — handy for reusing the same URL in several places or keeping long links out of the running text.
- **Fenced code blocks take a language right after the opening fence** (` ```json `, ` ```yaml `, ` ```javascript `) — that's what tells the renderer which syntax-highlighting rules to apply; leave it off and the block still renders, just without coloring.
- **Callouts** (GitHub calls them alerts): a blockquote whose first line is exactly `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` becomes a titled box in that tone. The marker takes any case, but must be alone on the first line and the quote must say something after it; a callout inside a list or another quote stays a plain quote, as on GitHub. Bifrost renders them in Edda's preview, the share page, the HTML and PDF exports, the file preview and Saga's slides:

> [!TIP]
> Written as `> [!TIP]` on one line, then `> ` and the text on the next.

## Facts worth knowing

- **Raw HTML is often allowed inline** — most Markdown renderers pass it straight through. Bifrost sanitizes everything through DOMPurify before display, so a `<script>` tag (or anything else dangerous) is stripped rather than executed, no matter who wrote it.
- **`---` on its own line is a horizontal rule** — but the same three characters mean different things by context: at the very top of a file, many tools read it as the start of YAML front matter instead; inside a Saga presentation, it's the marker that ends one slide and starts the next.
- **There's no single official spec for "plain" Markdown** — [CommonMark](https://commonmark.org/) is the closest thing to a formal standard, and GitHub-Flavored Markdown (GFM) is CommonMark plus tables, strikethrough, task lists, and automatic linking.
- **Line breaks inside a paragraph need two trailing spaces (or a `<br>`)** — a single newline in the source is treated as a plain space when rendered.

## Common mistakes

- Writing `#Heading` with no space after the `#` — most renderers require the space to treat it as a heading at all, and quietly leave it as plain text otherwise.
- Forgetting the blank line before and after a block element (a list, a code fence, a blockquote) — Markdown generally needs that surrounding blank line to recognize where the block starts and ends.
- Nesting a list under another item with inconsistent indentation — a nested list generally needs to line up with the text of the parent bullet, not just be indented "some," or it renders as a new top-level list instead of a nested one.

## Import from a GitHub link

**From URL**, beside Import, opens a public file from GitHub: paste a file's link (`github.com/<owner>/<repo>/blob/<branch>/<path>`, or its `raw.githubusercontent.com` address) or a Gist's link, and it opens exactly as a file you picked would, with the same size limit. A repository's link, or a folder's, opens its README.

- **Your browser asks GitHub directly**, and only when you press **Load**; Bifrost's server is not involved. It and **Render with GitHub** (below) are the only actions in this editor that ask another site for anything, though the preview loads any image a document links to, as every Markdown viewer does: a README's badges come from their own hosts. GitHub sees your IP address and which file you asked for, never your document.
- **GitHub allows 60 of these requests an hour per network**, shared by every device on it, and the dialog shows what is left. A branch whose name has a `/` in it can take up to three. A private repository cannot be read: GitHub answers as if the file were not there.
- **Copy link** makes a `/edda?from=<link>` address that opens the dialog with the link filled in, for a README badge or a message. Nothing is fetched until whoever opens it presses Load.

## See it as GitHub renders it

The preview has a **Bifrost | GitHub** switch. **GitHub** shows the document as GitHub's own Markdown API renders it, in GitHub's look (light or dark, following your theme), so a table, a task list or a callout can be checked against GitHub itself.

- **Nothing is sent until you press Render with GitHub.** Then your browser sends this document's text to GitHub, which sees your IP address and the text; Bifrost stores none of it. Switching, typing and opening a document never send anything. After an edit the render says it is out of date, and **Render again** sends the new text.
- **It counts against the same 60 requests an hour** as From URL; the pane's header shows what is left and when it resets. GitHub renders at most 400 KB.
- **It is GitHub's comment style**: a single line break inside a paragraph shows as a break, where a `.md` file on github.com joins the lines (GitHub's README style leaves task lists and callouts unrendered, so it is not used). github.com also draws math, diagrams and mentions with scripts of its own, so a page there can differ. A Mermaid block is drawn by Bifrost; relative links and images are left out, because there is no repository to resolve them against.

## Example

```markdown
## Release notes

- **Added**: dark mode
- **Fixed**: a login bug

> Ship early, ship often.
```

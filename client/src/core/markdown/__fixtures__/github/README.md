# Recorded GitHub output (PLAN-46)

These are the only recorded GitHub responses in the repository. Each `.html` file is exactly what GitHub's Markdown API returned for the `.md` file of the same name: `POST https://api.github.com/markdown` with `{ "text": <the .md file>, "mode": "gfm" }`, the request Edda's GitHub preview makes. They were recorded once, anonymously, from headless Chromium on 2026-12-12. They are GitHub's words, not Bifrost's: never edit them by hand. Re-record them if GitHub's output changes.

- `corpus.md` covers a table, a task list, strikethrough, autolinks, a footnote, a callout, `<details>`, highlighted and plain code, emoji shortcodes, math, a Mermaid fence, in-page, relative, absolute and mail links, relative and remote images, hostile raw HTML (script, handlers, `javascript:`, a form, an iframe, SVG with `<style>`), duplicate headings and a non-ASCII heading.
- `callouts.md` covers the callout rules: every type, any case, trailing spaces and a tab after the marker, text after the marker, a marker that is not first, an unknown type, an empty body, a callout inside a list and inside another blockquote, a body holding a list, code and a table, several paragraphs, escaping, a space before the marker, a lazy continuation line, a blank line after the marker, and two markers back to back.

`callouts.md` keeps deliberate trailing spaces (case 4) and a tab (case 17); `.editorconfig` leaves trailing whitespace alone in Markdown files.

Read by:

- `../../alerts.test.ts`: Bifrost's own callouts (`renderMarkdown`) must match GitHub's markup for every case in `callouts.md`, after removing what is deliberately different (GitHub's octicon `<svg>`, the `<br>` that comment mode adds for a single line break, and whitespace between tags).
- `../../githubHtml.test.ts`: what `prepareGithubHtml` keeps and removes from GitHub's real output.

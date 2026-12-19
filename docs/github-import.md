# Import from a GitHub link

Runestone, Edda, Groot and Atlas have a **From URL** button beside Import. Paste
a link to a public file on GitHub, or to a Gist, press **Load**, and the file
opens exactly as if it had been picked from disk: the same size limit
(`<EDITOR>_MAX_DOC_KB`), the same title, the same "Imported …" notice. In Edda a
repository's link, or a folder's, opens that README.

It works the same on the hub and on the standalone site, because Bifrost's
server takes no part: the visitor's browser asks GitHub directly.

## The links it reads

| Link                                                                                         | What opens                                                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `github.com/<owner>/<repo>/blob/<ref>/<path>`                                                | That file                                                          |
| `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>` (also `refs/heads/…`, `refs/tags/…`) | That file                                                          |
| `github.com/<owner>/<repo>` and `…/tree/<ref>[/<dir>]`                                       | Edda only: the README there                                        |
| `gist.github.com/[<user>/]<id>[/<revision>]`, with or without `#file-<name>`                 | The Gist's file the editor can open; a choice if there are several |
| `gist.githubusercontent.com/<user>/<id>/raw/…/<file>`                                        | That file of the Gist                                              |

The scheme and `www.` are optional. A link is refused, with no request, when its
extension is not one the editor opens (the message names the editor that does),
when it points at a folder in an editor that has no README, or when it is not on
one of those five hosts.

## What is requested

Every request goes to `https://api.github.com` (and, for a long Gist file, its
`gist.githubusercontent.com` address), as a plain `GET` with one header,
`Accept`, so the browser sends no CORS preflight:

| Request                                                                                              | Used for                                          |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `GET /repos/{owner}/{repo}/contents/{path}?ref={ref}` with `Accept: application/vnd.github.raw+json` | A file: GitHub answers its bytes, up to 100 MB    |
| `GET /repos/{owner}/{repo}/readme[/{dir}][?ref={ref}]`                                               | Edda's README: its name and base64 text           |
| `GET /gists/{id}[/{revision}]`                                                                       | A Gist: every file, with its text                 |
| `GET {raw_url}`                                                                                      | A Gist file GitHub sent truncated, on choosing it |

The body is read as a stream and dropped the moment it passes the editor's
limit, so an oversized file costs a few kilobytes and says "That file is over
the … limit." Requests time out after 15 seconds, and closing the dialog
cancels one in flight.

## What GitHub sees

What any web request carries: the visitor's IP address, their browser's
`User-Agent` and language, the page's origin (CORS sends it; a page cannot
suppress it), and the path asked for. It gets no cookies (`credentials: 'omit'`),
no referrer (`referrerPolicy: 'no-referrer'`), and nothing of the document in
the editor. A request happens only on a click: never on typing, on opening the
page, or on opening a `?from=` link.

In Edda, the preview loads any image the imported Markdown links to from that
image's own host, as it does for any document with remote images: a README's
badges (shields.io and the like) are fetched when the preview shows them. That
is the preview's behaviour, not From URL's, and it is the same for a README
picked from disk.

Bifrost's own log records only that an import failed and how
(`github import failed: rate-limited (403)`), never the link.

## The limit: 60 an hour, per network

GitHub allows an anonymous visitor 60 API requests an hour, counted by IP
address, so every device behind one home router or office NAT shares one
budget. Each attempt costs one, a 404 included, and so does a repeated import
(GitHub counts a `304` revalidation too). The dialog shows what is left after
every request, and the time it resets when it runs out. There is no token
option: it would be a secret the browser has to keep. Edda's GitHub preview
spends from the same budget (`docs/github-preview.md`).

## Branches with a `/` in their name

A link such as `github.com/o/r/blob/feature/login/src/app.json` does not say
where the branch ends and the path begins. Bifrost tries the shortest branch
first (`feature`, then `feature/login`, …) and stops at the first answer that is
not a 404, so a slashed branch costs one request per guess, three at most. A
link whose ref is a full 40-character commit SHA needs only one.

## Share a link: `?from=`

`/runestone?from=<github-link>` (also `/edda`, `/groot`, `/atlas`) opens the
dialog with the link filled in, ready for **Load**. Nothing is requested and
nothing in the editor changes until the person presses it, so a crawler or a
link preview cannot spend anyone's budget, and the parameter is dropped from
the address bar. A saved document's page ignores it. The dialog's **Copy link**
builds one from the link in the box.

## Troubleshooting

| The dialog says                                               | Why                                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| GitHub couldn't find that.                                    | The file, branch or repository does not exist, or the repository is private: GitHub answers both the same way.     |
| GitHub's anonymous limit is used up for this network.         | 60 requests this hour from this IP. Wait for the reset time shown.                                                 |
| Couldn't reach GitHub.                                        | No internet, a blocked host, or a firewall. A hub on a LAN with no internet answers this; the editor is untouched. |
| GitHub took too long to answer.                               | 15 seconds passed. Try again.                                                                                      |
| That file is over the … limit.                                | The editor's `<EDITOR>_MAX_DOC_KB`.                                                                                |
| Runestone opens .json, .jsonc and .jsonl files; this one is … | The link's extension belongs to another editor, named in the message.                                              |
| This Gist has no file named …                                 | A raw Gist link names a file the Gist no longer holds (deleted or renamed). The message lists what it holds.       |

A Content Security Policy added in front of Bifrost later must allow
`connect-src https://api.github.com https://gist.githubusercontent.com`, or every
import fails as "Couldn't reach GitHub".

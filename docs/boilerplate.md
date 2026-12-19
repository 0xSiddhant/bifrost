# Boilerplate: `.gitignore` and `LICENSE` files

**Boilerplate** (`/boilerplate`, a card on Diagon Alley that opens a page of
its own, as Portkey's does) makes the two files most new repositories start
with:

- **.gitignore**: pick the languages, frameworks, operating systems and editors
  a project uses. The chosen templates are combined in the order you pick them,
  each under a `### Name ###` line, exactly as GitHub publishes them.
- **License**: pick one of GitHub's licences, fill in the fields GitHub would
  fill (the year and the copyright holder for MIT and the BSD licences; a
  project name, URL or email for the few that ask), read its permissions,
  conditions and limitations in GitHub's own words, then copy or download it.

It works the same on the hub and on the standalone site, online or off, because
**the page contacts nothing**: the templates and licences are a snapshot
bundled with it. The file and the licence are in the URL
(`/boilerplate?file=license&license=apache-2.0`), so a choice is linkable; a
query rather than a sub-path, because the standalone site answers an unknown
sub-path with a 404. The picks and the fields last while the page is open, so
switching between the two files keeps them.

## Where the data comes from

| File (`client/src/features/boilerplate/data/`) | Source | Terms |
| --- | --- | --- |
| `gitignore.json` | [`github/gitignore`](https://github.com/github/gitignore): every template at the root and in `Global/` (not `community/`) | CC0 |
| `licenses.json` | [`github/choosealicense.com`](https://github.com/github/choosealicense.com): every licence in `_licenses/`, and the rule wording in `_data/rules.yml` | The licence texts are the licences; the descriptions and rule wording are CC BY 3.0, credited in the tool's footer |

`choosealicense.com` is the catalogue GitHub vendors into
[licensee](https://github.com/licensee/licensee) for its licence picker and its
licences API. The API's `GET /licenses` lists only the 13 licences the
catalogue does not mark `hidden`, and GitHub's picker shows the same 13; the
tool offers all 47, with GitHub's three featured ones (MIT, Apache 2.0,
GPL 3.0) first.

Each file records its `source` (the repository, the commit and its terms) and
`generatedAt`, and the tool shows both, so the snapshot's age is stated rather
than hidden. Nothing checks the age: a test that failed because the calendar
moved would be a time bomb.

## Refreshing it

```sh
./bifrost boilerplate
```

It makes a shallow clone of each repository into a temporary folder (two
clones: no API, no token, no rate limit), reads them, checks the result and
only then rewrites both files. It stops, and leaves both files as they were, if
a clone fails, if `github/gitignore` is no longer CC0 or the catalogue's README
no longer says its content is CC BY 3.0 (the owner decides), if a file cannot
be read, or if the snapshot fails its checks: at least 100 templates and 30
licences, unique ids, nothing empty, every rule a licence names worded in
`rules.yml`, and the templates and licences the tool is built around present.

It is part of every release, not a scheduled job: the `release` skill runs it
before the `develop` → `main` PR ([releasing.md](releasing.md)). When no template,
licence or rule wording has changed since the last refresh, it says `nothing
new upstream` and leaves both files untouched, even if either repository has
new commits (choosealicense.com's site pages and translations change often;
the licences rarely). A file then keeps citing the commit its data was read
at, which still holds that data. So the step costs two clones and no diff. When something changed, the refresh goes to
`develop` in its own small PR before the release: each template and each
licence is one line, so the diff reads per record, and
`boilerplateData.test.ts` holds the committed files to the same checks.

## Why every `/` is written `\/`

The standalone build must not be able to reach a server, and
`scripts/check-standalone.ts` fails it on any `/api/`, `EventSource` or `/go/`
in the bundle. Real templates contain those strings (`Dart`'s and `Flutter`'s
`doc/api/`, links to `nodejs.org/api/` in `Node` and `bun`), and a refresh can
add more. Rather than loosen the guard for data, the generator writes every `/`
as `\/`, which is valid JSON that decodes to the same text. Each pane imports
its file as text (`?raw`) and parses it the first time it shows; the bundler
doubles the backslash inside its string literal, so the bundle holds `/api\\/`,
never `/api/`. `EventSource` has no slash to escape, so the generator scans the
finished text for all three and refuses to write a file that holds one.

## Behaviour worth knowing

- **Nothing is de-duplicated.** Two templates that both ignore `.DS_Store`
  produce it twice. `.gitignore` is order-sensitive (a later `!pattern` re-includes
  what an earlier line excluded), so removing a repeated line can change what
  the file means.
- **Only `\r\n` is changed.** `Global/macOS` ignores `Icon[\r]`: a real
  carriage return, which the snapshot keeps. The output is a `<pre>`, because a
  textarea would turn it into a line break; a copy and paste can still do that,
  which the pane says, and Download keeps it exact.
- **Downloads are `application/octet-stream`.** Chromium adds `.txt` to a
  `text/plain` download that has no extension of its own (`LICENSE.txt`), and
  drops a leading dot whatever the type, so the `.gitignore` arrives as
  `gitignore`; the pane says to rename it.
- **Only GitHub's fields are filled**: `[year]`, `[fullname]`, `[project]`,
  `[projecturl]`, `[email]` (and `[login]` and `[description]`, which no
  licence uses today). Other placeholders, such as Apache's `[yyyy]` or the
  GPL's `<name of author>`, belong to a licence's instructions for source-file
  notices; they are left as published and named under the text.
- **The summary is information, not legal advice**, and says so.

## Offline

The Offline switch warms the toolbox together with both panes, which carry the
data; see [offline-mode.md](offline-mode.md) for the weight that adds.

---
name: release
description: Cut a Bifrost release (develop → main). The version bump, changelog, tag, GitHub Release, and back-merge are automated by .github/workflows/release.yml on push to main — this skill covers only the preflight and the develop→main merge PR, then confirms the automation ran. Use when the owner says "release", "cut vX.Y.Z", or "merge to main".
---

# Release — develop → main

`.github/workflows/release.yml` runs on every push to `main`: it computes the
semver bump from conventional commits since the last tag, bumps root + workspace
`package.json` (every workspace in the root's `workspaces`: server, client, web,
cli and e2e), regenerates
`CHANGELOG.md` (changelogen), rewrites root `README.md`'s CLI install command
between its `<!-- CLI_INSTALL_START -->` markers, commits
`chore(release): vX.Y.Z`, tags, publishes a GitHub Release with **two assets**
(the `bifrost-vX.Y.Z.tar.gz` deployment bundle and `bifrost-cli-X.Y.Z.tgz`), and
fast-forwards `main → develop`. A `chore:`/`docs:`-only merge produces no
release. Full reference: `docs/releasing.md`.

**Confirm both assets exist** on the published Release before calling it done —
the CLI install command in README points at the second one, so a release that
shipped only the tarball leaves that command 404ing.

**This skill never bumps versions, tags, or back-merges by hand** — it gets a
clean release onto `main` and verifies the workflow did the rest.

Hard rules: never push to `main` directly; every change reaches `develop` via
branch + PR first; every merge is performed by the owner (STOP and wait); the
develop→main PR is merged with a **merge commit, never squash** (squash would
destroy the conventional-commit history the workflow reads).

## Procedure

1. **Preflight** on a clean `develop`: every plan intended for this release is
   `done` in `.agents/memory/progress.md` and its merge commit exists on develop.
   Run the `verify` skill, then the browser journeys on WebKit, which CI does
   not run (`./bifrost test e2e webkit`; owner, 2026-11-27), and ask the owner
   for a look on a real iPhone or iPad. Confirm the repo secret **`RELEASE_TOKEN`** exists
   (fine-grained PAT, Contents + Workflows: write) — without it the workflow
   can't push. Abort on any mismatch.
2. **Boilerplate snapshot** (owner, 2026-12-18: a release step, not a
   scheduled job): run `./bifrost boilerplate` on `develop`. It ends with
   `nothing new upstream` and changes no file when GitHub's `.gitignore`
   templates, licences and rule wording are unchanged since the last refresh,
   even if either repository has new commits that touch none of them: go on. When it
   rewrites a file, branch `chore/boilerplate-refresh-<date>`, read the diff
   (one template or licence per line; a new placeholder is in its report), run
   `./bifrost test unit client` (the data test), commit
   `chore(client): refresh the boilerplate snapshot`, PR into develop, and STOP
   for owner merge. A refusal (a failed clone, changed terms, a guard needle)
   leaves the files as they were: report it to the owner, and release on the
   committed snapshot unless they say otherwise.
3. **Context sync** (branch `chore/context-sync-<date>` → PR → develop): run the
   `context-sync` skill so the docs match the code being shipped. STOP for owner
   merge.
4. **Release PR**: open `develop → main`, title `release: <summary>`, body =
   shipped summary. CI green. **STOP for the owner to merge with a merge commit.**
   Do NOT bump the version or edit the changelog here — the workflow owns that.
5. **Confirm the automation** (after the merge): the `Release` workflow run
   succeeds; a new `vX.Y.Z` tag and GitHub Release exist with both assets
   attached (`bifrost-vX.Y.Z.tar.gz` and `bifrost-cli-X.Y.Z.tgz`); the **`Publish image`** run that publishing the Release starts succeeds and the package has `X.Y.Z`; `CHANGELOG.md` updated; `develop` fast-forwarded to `main` (carries
   the `chore(release):` commit). Report the tag URL, release URL, and
   develop==main confirmation.
6. **Record it**: a one-line docs PR into `develop` sets the *Latest release*
   line in `.agents/memory/progress.md` to the new tag and date, and adds it to
   the journey if the release marks a step worth remembering.

## When it doesn't fire / needs a hand

- **Release published but no `Publish image` run** → the Release was made with the default `GITHUB_TOKEN`, whose events start no workflow; `RELEASE_TOKEN` must make it. Actions → Publish image → Run workflow on the tag, or `./bifrost docker publish vX.Y.Z`, republishes it (docs/standalone.md).
- **No release produced** and you expected one → check there was a `feat:`/`fix:`/
  breaking commit since the last tag (chore-only = intentionally no release).
- **Back-merge failed** (develop diverged after the release commit) → merge
  `main` into `develop` manually; never force.
- **Forcing a specific version** or a **hotfix from main** → see `docs/releasing.md`.

Version rule (what the workflow applies): `feat:`→minor, `fix:`→patch,
`!`/`BREAKING CHANGE`→major, since the last tag.

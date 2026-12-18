# Releasing

After v1.0.0 (cut by hand), releases are automated by
[`.github/workflows/release.yml`](../.github/workflows/release.yml). You never
edit versions or the changelog yourself.

## The normal flow

1. Land your work on `develop` via PRs as usual (conventional commits).
   Before opening the release PR, run `./bifrost boilerplate` to refresh the
   Boilerplate page's `.gitignore` templates and licences (the `release` skill's
   step 2). With nothing new upstream it changes no file; otherwise review the
   diff and land it the same way ([boilerplate.md](boilerplate.md)).
2. When you're ready to ship, open a **`develop` → `main`** PR and merge it
   (a merge commit is fine).
3. The push to `main` triggers `release.yml`, which — untouched by humans —:
   - reads every commit since the last tag and computes the bump
     (`feat:` → minor, `fix:` → patch, `!` / `BREAKING CHANGE` → major);
   - bumps the root and every workspace's `package.json` (`server`, `client`,
     `web`, `cli`, `e2e`: the root's `workspaces`, all committed) and regenerates
     `CHANGELOG.md` (changelogen);
   - rewrites the block between `<!-- CLI_INSTALL_START -->` and
     `<!-- CLI_INSTALL_END -->` in `README.md` with that version's real
     `npm install -g <release URL>` command — the URL is deterministic from the
     version, so it never has to wait on the release below;
   - commits `chore(release): vX.Y.Z` (bump + changelog + that README line, one
     commit), tags `vX.Y.Z`, pushes;
   - packs the CLI workspace (`npm pack -w cli`) into `bifrost-cli-X.Y.Z.tgz`;
   - publishes a **GitHub Release** with that version's changelog section and
     **two assets**: the `bifrost-vX.Y.Z.tar.gz` production build (rollback
     artifact / PM2 deployment bundle) and `bifrost-cli-X.Y.Z.tgz`, which is
     what `npm install -g <url>` installs;
   - merges **`main` → `develop`** (a fast-forward when possible) so develop
     carries the bump.

4. Publishing that Release starts
   [`.github/workflows/publish-image.yml`](../.github/workflows/publish-image.yml)
   (a separate workflow, so a failed image never marks the release red): it builds
   the standalone site's image, smoke-tests it and pushes it to
   `ghcr.io/<owner>/bifrost-standalone` as `X.Y.Z`, `X.Y`, `latest` and
   `sha-<commit>` (`latest` and `X.Y` only ever move forward). It deploys
   nothing: the server pulls the image itself (`scripts/deploy-standalone.sh`).
   `./bifrost docker publish vX.Y.Z` runs it again for a release.
   See [standalone.md](standalone.md#deploy-a-published-image).

A `chore:`/`docs:`-only merge to `main` produces **no release** (nothing
releasable since the last tag).

## One-time setup: the release token

Pushing to protected `main`/`develop` and tagging needs a token that bypasses
branch protection. Create a **fine-grained PAT**:

- Repository access: this repo only.
- Permissions: **Contents: Read and write**, **Workflows: Read and write**.
- Save it as the repo secret **`RELEASE_TOKEN`**
  (Settings → Secrets and variables → Actions).

Without it the workflow can check out but can't push the release commit.

Guards already in place: a **loop guard** (the workflow ignores its own
`chore(release):` commit) and a `concurrency` group (one release at a time).

**The same token is what makes the image publish.** `release.yml` creates the
GitHub Release with `RELEASE_TOKEN`, and an event caused by the default
`GITHUB_TOKEN` never starts another workflow, so a release made with that one
would publish no image. If a release ever produces no `Publish image` run,
check this token first.

## Forcing a specific version

Let the commit types drive it normally. To force a bump (e.g. jump to 2.0.0
without a `!` commit), do it by hand on `main` and let the tag stand:

```bash
git checkout main && git pull
npm version 2.0.0 --no-git-tag-version --workspaces --include-workspace-root
npx changelogen@latest --release --no-commit --hideAuthorEmail   # regenerate CHANGELOG only
git commit -am "chore(release): v2.0.0"
git tag v2.0.0
git push origin main --follow-tags
```

The workflow's loop guard skips the `chore(release):` commit, so it won't
double-fire; create the GitHub Release manually (`gh release create v2.0.0`).

## Hotfixes

Branch from `main` (not develop), fix, PR **into `main`**:

```bash
git checkout -b fix/urgent main
# ... fix ...
```

Merging the `fix:` PR to `main` triggers a patch release automatically.
`.github/workflows/sync-develop.yml` merges the fix into `develop` (a regular
merge commit, never a squash), and the release's back-merge then carries the
bump. The sync runs on every push to `main` except develop→main merges and
`chore(release)` commits, so any change that reaches `main` some other way lands
on `develop` too. If the sync hits a merge conflict the job fails — merge `main`
into `develop` manually.

## Security updates

`.github/dependabot.yml` has Dependabot open a pull request into `main` as soon
as a security advisory is published against any npm dependency, direct or
transitive, instead of the daily `audit.yml` run being the first to notice.
Version updates are off: it opens security fixes only.

- A runtime dependency's fix is titled `fix: bump …`. Merging it cuts a patch
  release and a new standalone image, exactly like a hand-made hotfix.
- A dev-only dependency's fix is titled `chore: bump …` and cuts no release.
- Review it like any hotfix: CI must be green, and the `npm audit` rules in
  `.agents/rules/coding.md` still apply (prove the fix on what uses the
  package).

**One-time setup:** in the repository's Settings → Advanced Security (called
"Code security" on some plans), switch on **Dependabot alerts** and
**Dependabot security updates**. Without them the file does nothing.

## Deliberately excluded

No npm publish (not a library — the CLI ships as a Release asset installed by
URL, which needs no registry account and no globally-unique package name), and
no image for the hub: the Mac runs it native (PM2 or launchd). Until 2026-11-29
there was no container registry push either; the standalone site's image is the
consumer that changed that (the owner's cloud machine), and it is the only image
published. The hub's images (`api`, `web`) stay build-from-source until a Linux
host actually pulls them.

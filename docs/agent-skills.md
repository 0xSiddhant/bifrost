# Agent skills

A **skill** is a folder with a `SKILL.md` that teaches an AI coding agent one job: a procedure to follow, or know-how to apply. The agent always sees each skill's one-line description and reads the full text only when a task matches it or you call it by name (`/verify`), so an unused skill costs one line of context.

Bifrost's skills live in `.claude/skills/`. `.agents/skills` links to that folder, so Claude Code, Codex and other agents find the same set.

## Bifrost's own skills

Written for this repository, in the order the work happens.

| Skill | When | What it does |
| --- | --- | --- |
| `new-plan` | The owner asks for a new feature | Drafts a numbered PLAN file in the format the existing plans use, checked against the real code, then reviews its own draft |
| `new-module` | A plan introduces a module | Scaffolds the server slice and the client feature inside the boundary rules |
| `db-migration` | Any change to `server/src/core/db/schema.ts` | Edits the schema and generates its migration as one unit, tested on an upgraded and a fresh database |
| `theme` | A new theme or a palette change | Writes a theme JSON that validates, passes the contrast floor and gives each card its own colour |
| `verify` | Before every commit and PR | Runs the full gate: audit, lint, typecheck, tests, build, end-to-end |
| `live-verify` | After a visible or server change | Builds and runs the real app, drives headless Chromium, takes screenshots |
| `release` | "release", "cut vX.Y.Z" | The preflight and the `develop` → `main` PR; the workflow does the rest |
| `context-sync` | At each release, or when the docs feel stale | Checks `.agents/` against the code and fixes what drifted |

## Skills from skills.sh

Installed from [skills.sh](https://skills.sh). Each one passes that site's three security audits (Gen Agent Trust Hub, Socket, Snyk) and was read in full before it was committed. They are **reference, not rules**: where one disagrees with `.agents/`, Bifrost wins. The known clashes are in [`.agents/rules/coding.md`](../.agents/rules/coding.md), "Third-party agent skills".

### Writing code

- **`ponytail`** (`dietrichgebert/ponytail`): *the smallest change that fully solves the task.* Agents tend to write too much: a library for a date picker, a helper nobody asked for. Before writing, it asks in order: is it needed at all, is it already in the codebase, does the standard library or the browser do it, does an installed package, can it be one line. It never cuts validation, error handling, security or accessibility, and leaves a small test for real logic. Each reply ends with what it skipped and any risk. Use `/ponytail lite` or `full` (the default), not `ultra`, which argues with the request, and in plan work the request is the owner's PLAN file. Only its `SKILL.md` is here, not the plugin's hooks.
- **`karpathy-guidelines`** (`forrestchang/andrej-karpathy-skills`, from Andrej Karpathy's notes on how AI agents go wrong when coding): *four habits.* Think before coding: state assumptions, lay out the options instead of picking one silently, ask when unclear. Simplicity first, which `ponytail` also covers. Surgical changes: every changed line traces back to the request, with no tidying of nearby code and no drive-by refactors, so diffs stay small and reviewable. Goal-driven: turn each task into a check that proves it done ("fix the bug" becomes "write a failing test, then make it pass").
- **`fastify-best-practices`** (`mcollina/skills`, by Fastify's lead maintainer): *Fastify 5 as it is meant to be used.* The API server and the web host are Fastify, and every module is a Fastify plugin. 19 topic files: plugins, routes, schemas and serialization, hooks, errors, `inject()` tests, Pino, `@fastify/http-proxy`. It prefers `env-schema`, TypeBox, Node type stripping and `node:test`; Bifrost keeps dotenv + zod, plain JSON Schema, `tsc` and Vitest.

### Planning

- **`grilling`**, with **`grill-me`** as its `/grill-me` shortcut (`mattpocock/skills`): *a tough interview before building.* It questions a plan in rounds of numbered questions, each with a recommended answer, so "yes" accepts it. It looks facts up itself and asks you only for decisions, so gaps surface before `new-plan` writes the plan, not halfway through the code.

### Testing

- **`property-based-testing`** (`trailofbits/skills`): *tests that try thousands of inputs.* An example test checks a few hand-picked cases; a property checks a rule against random inputs and shrinks any failure to the smallest one. It uses fast-check, which `e2e/` already runs for fuzzing. Natural targets: compress then decompress returns the input (Brotli), parse then save keeps the document (Runestone, Groot, Atlas), applying a diff's patch gives the new text (Variant), sanitizing twice changes nothing (Markdown). fast-check in the server or client tests is a new dev dependency, so it goes through the usual audit.

### UI

- **`web-design-guidelines`** (`vercel-labs/agent-skills`): *a line-by-line UI review.* Point it at files (`/web-design-guidelines client/src/features/edda/*.tsx`) and it reports `file:line` findings against Vercel's Web Interface Guidelines: focus, forms, touch, safe areas, theming, copy. The rules are bundled and pinned; it fetches nothing.
- **`accessibility`** (`addyosmani/web-quality-skills`): *a WCAG 2.2 audit of the running app.* It runs Lighthouse or axe, checks the accessibility tree and the keyboard, fixes the source and re-runs. It pairs with `live-verify`. Both UI skills flag Heimdall's hidden entry, which is deliberate.

### CI and scripts

- **`github-actions-hardening`** (`github/awesome-copilot`, GitHub's own repository): *a security review of the workflows.* `release.yml` pushes to `main` with a personal access token and `publish-image.yml` publishes to GHCR, so a mistake there hands out real power. It checks untrusted text reaching a shell through `${{ }}`, risky triggers, token scopes and action pinning. It will flag the tag-pinned actions (`@v4`); its fix, Dependabot bumping SHA pins, needs the owner, since Dependabot opens npm security updates only.
- **`bash-defensive-patterns`** (`wshobson/agents`): *safer shell scripts.* The nine scripts in `scripts/` deploy, back up and start the hub. It brings strict mode, quoting, error traps, safe temporary files and scripts that are safe to run twice.

## Adding, updating and removing

Only through the `skills` CLI, with telemetry off, so `skills-lock.json` stays true:

```bash
DISABLE_TELEMETRY=1 npx skills add https://github.com/<owner>/<repo> --skill <name> -a claude-code -y
```
```bash
DISABLE_TELEMETRY=1 npx skills check
```
```bash
DISABLE_TELEMETRY=1 npx skills update <name>
```
```bash
DISABLE_TELEMETRY=1 npx skills remove <name>
```

The CLI copies the skill into `.claude/skills/<name>` and pins its source in `skills-lock.json`. Commit both: cloud sessions start from a clone and see only what is committed. Never edit a vendored skill, since the next update overwrites it; Bifrost's own guidance goes in `.agents/` or a project skill. Never pass `--discover`, which installs every other skill of a source.

Before adding one: read every file (a skill runs with the agent's full permissions), check its three audits on skills.sh, prefer a source kept by the tool's own maintainers, and never take one from a `*.surge.sh` source.

## On your own computer

A skill installed with `-g` works in every repository on that machine, but never in a cloud session. Worth having everywhere: `ponytail` (as its plugin: `/plugin marketplace add DietrichGebert/ponytail`, then `/plugin install ponytail@ponytail`), `karpathy-guidelines`, `grilling`, `property-based-testing`, `github-actions-hardening` and `bash-defensive-patterns`. Keep `fastify-best-practices` to this repository: elsewhere it would give Fastify advice to an Express project.

# AGENTS.md for the Dozo fork

Layered on top of the root `AGENTS.md`, which stays untouched and still governs code style, tests
and public-repo hygiene. Where the two differ on how to change files, this one wins.

## Invariants

- Never edit upstream files. Two exceptions, both held by `make olc` as exact file names:
  - the marked block at the top of the root `README.md`;
  - the issue forms `.github/ISSUE_TEMPLATE/config.yml`, `bug.yml` and `self-host.yml`, which the
    fork replaces whole. GitHub reads them from that path only, so a new file cannot override them,
    and upstream's sent reports to upstream. They must not name upstream and must not be deleted.
- Other community files are new files: `.github/README.md`, `.github/SECURITY.md` and
  `.github/CONTRIBUTING.md` (GitHub shows them before the root ones, which stay upstream's),
  `.github/PULL_REQUEST_TEMPLATE.md` and `.github/ISSUE_TEMPLATE/dozo-*.yml`.
- Put work in `dozo/`, or in new `dozo-*` files inside upstream directories (see below).
- To change upstream behaviour or wording, add an anchored rule in `dozo/brand/brand.json`. It is
  applied to a staged copy at build time. Do not patch the source.
- A dependency upstream does not ship goes in `dozo/deps/<list>.json` with exact versions and the
  integrity of every package it adds, never in an upstream `package.json` or lockfile. The brand
  step adds it to the staged tree and fails (exit 2) when the lockfile would move any version or
  integrity upstream locked, or gain a package the list does not name: `dozo/deps/README.md`.
- Never rename technical identifiers by hand. Which ones the overlay keeps (`@rakazo/*`, `RAKAZO_*`,
  DB names, headers, storage keys, cookies, `rakazo://`) and the few persisted ones it renames on
  purpose: `dozo/brand/README.md`, "Identifiers".
- Never hand-edit `messages.po` files.
- Never commit branded output or `dozo/.stage/`. The screenshots in `dozo/brand/assets/readme/` are
  not build output: they are the pictures `.github/README.md` shows, taken from a local stack with
  placeholder data.
- Keep `NOTICE` and `LICENSE` untouched. Attribution additions go in `dozo/NOTICE`.
- The fork's own files are under the Elastic License 2.0 (`dozo/LICENSE`, never reworded); upstream's
  stay Apache-2.0. `dozo/NOTICE` holds the one list of which file is which: a new kind of fork file
  goes there. Dozo is "source available", never "open source" (`make olc` holds the landing page and
  `.github/README.md` to it).
- `LICENSE-DOZO` is a new root file without the `dozo-` prefix: GitHub lists a second licence only
  from a root file named `LICENSE*`. If upstream ever adds that name, the sync conflicts: keep ours.
- Never claim endorsement by or affiliation with Rakazo. Never reuse upstream's logo or mascot.

## Fork features inside upstream directories

- Fork-only source files live inside upstream directories with a `dozo-` filename prefix, so
  upstream tooling (Vitest, Biome, tsc) covers them. `make qa` runs `dozo-*.test.ts(x)`.
- Reach an upstream file only through an anchored rule, preferably one import redirect to a
  `dozo-*` wrapper that re-exports the same name. List the wrapper in the rule's `requires`.
- Rules fail loudly: exit 2, naming rule and file. `--strict` semantics: `dozo/brand/README.md`.
- Deviation: the local-model catalog (model names, runtime, hardware) lives in
  `apps/web/src/lib/dozo-local-model-catalog.ts`, not in `packages/core/src`. It has a single
  consumer and core placement would need an extra anchor. Move it to core when a second surface
  needs it.
- A bot's colour is the one picked for it from upstream's `BOT_COLOR_LIST`: `dozoBotColor` in
  `packages/core/src/dozo-avatar-art.ts` is the one reader, for the accessory, your own bubble and
  the notification portrait. Deviation: each character's own colour, used only to choose the
  character nearest a bot's hue, lives in `DOZO_BOT_PALETTE` there, not in `@rakazo/ui-tokens`,
  because upstream's `botColors` has seven different hues. `packages/ui-web/src/dozo-shell.css` writes the colours no token
  carries: the seal dot's red, the logo band's red for `packages/ui-web/src/dozo-logo.tsx`, as the
  brand file `dozo/brand/assets/logo-dark.svg` has it (a test holds drawing and file equal), and the
  dragon's night-blue visor and cream eyes (`dozo/README.md`).
- Closed registration: `SIGNUPS_ENABLED=false` reaches the client as `signupsOpen` in the public
  auth capabilities (anchored rules in `packages/contracts/src/account/auth.ts` and `apps/api/src/app.ts`).
  `apps/web/src/pages/dozo-auth.tsx` then shows sign-in at the sign-up address and
  `dozo-shell.css` hides the link to sign-up. The field exists only in the staged tree.
  The mobile sign-in screen follows the same field through `apps/mobile/lib/dozo-signups.ts` and
  six anchored rules in `apps/mobile/app/sign-in.tsx` (no wrapper can reach the screen's own mode
  state): closed means sign-in first and no link to sign-up, re-read when the server changes.
- Hosted plans: `packages/contracts/src/dozo-plans.ts` renames upstream's own-model tiers to Free,
  Premium and Premium Plus and makes the first one free with no hosted computer. Premium Plus keeps
  its price but is not offered (`DOZO_PLANS_OFFERED`); Premium is coming soon until `DOZO_PLANS_ON_SALE` lists it, and the
  server refuses to bill a plan that is not on sale. Tier ids (`standard`, `pro`, `max`) and price
  lookup keys never change. What the rules around it do and the known limits: `dozo/README.md`,
  Hosted plans. Never write a price the owner has not set.

## Adding a fork feature

Add a file and one line in a hub below; a new anchored rule needs a reason none of these fits.

- Signed-in procedures: the contract's key in `packages/contracts/src/dozo-features.ts`, its
  routes (`...xRoutes(ctx)`) in `apps/api/src/dozo-features.ts`.
- Signed-out HTTP: one `mountX(app, prisma, clientIp)` line in `apps/api/src/dozo-public-routes.ts`.
- Share link of a new kind: the server's loader in `apps/api/src/dozo-share-kinds.ts` and its
  signed-out page in `apps/web/src/pages/dozo-share-renderers.ts`, same key. Links, expiry,
  revoking and the rate-limited `/s/<token>` read are `apps/api/src/dozo-share-links.ts`.
- Web: a surface over the shell in `apps/web/src/pages/dozo-surfaces.tsx` (open it with
  `openDozoSurface`); a bot's menu item or settings row in
  `apps/web/src/pages/shell/dozo-bot-extensions.tsx`. Every entry loads lazily. A web read the
  roster signal makes stale (it fires on any event in a chat of the member's Spaces): its query
  path in `ROSTER_READS` of `apps/web/src/lib/dozo-stream-changed.ts`.
- Mobile: a bot settings row or a bot action hook in `apps/mobile/components/dozo-extensions.tsx`;
  a new screen is a file under `apps/mobile/app/`.

## Commands

- `make olc`: run after every change. Must finish in under 30 seconds. A missing Node image or a
  missing `upstream-main` ref is a failure, never a skip (the ref: `dozo/SYNC.md`, Prerequisites).
- `make qa`: run before merge. Per-step logs in `dozo/.stage/logs/`.
- What each gate runs, the coverage floors, variables and exit codes, and the local-versus-CI stage
  difference: `dozo/docker/README.md`. Do not lower a floor to get green.
- `dozo/docker/upstream-tests.sh` (CI job `dozo-upstream-tests`): upstream's tests on the branded tree
  against `dozo/brand/upstream-tests-known.tsv`; a fork change that turns one red fixes it or lists it
  with its class and reason (`dozo/docker/README.md`, Upstream tests).
- `dozo/docker/postgres-tests.sh` (CI job `dozo-postgres-tests`): every `dozo-*.postgres.test.ts` on
  the branded tree against a throwaway Postgres, in UTC and two other database time zones.
- `make olcum`: code quality and readability scores against `dozo/metrics/baseline.json`; the
  fork's target is 90 for both (`dozo/metrics/README.md`). Not part of `olc` or `qa`.
- `dozo/sync.sh`: merge upstream. Read `dozo/SYNC.md` first.
- Project status and known limits: `dozo/README.md`.

## Docker only

- Install nothing on the host. No host node or pnpm. No `pnpm install` on the host. The one
  owner-accepted exception is `dozo/brand/assets/build.sh`, which renders the logo files with host
  node, python3 and Brave; run it only when the logo masters change.
- The macOS app (`dozo/desktop/`) is the second exception: Docker cannot build one. Build it only
  with `dozo/desktop/build.sh`, which keeps Rust and the Tauri CLI in `dozo/desktop/.toolchain/`
  and writes nothing to `~/.cargo`, `~/.rustup`, a shell profile or Homebrew.
- The iOS app (`dozo/mobile/`) is the third exception: Docker cannot build one. Build it only with
  `dozo/mobile/build.sh`, from the branded staged tree, never in `apps/mobile`. It keeps Node, pnpm,
  CocoaPods and every cache in `dozo/mobile/.toolchain/` and the build in `dozo/mobile/.build/`, and
  writes nothing to `~/.npm`, `~/.cache`, `~/.cocoapods`, Xcode's DerivedData, a shell profile or
  Homebrew. No Apple account, signing, device or cloud build: `dozo/mobile/README.md`.
- Run tooling in Docker, for example `docker run --rm -v "$PWD":/repo -w /repo node:24.24-slim node ...`.
- Do not stop or remove containers, images or volumes you did not create.
- Never read or print `.env` files or secrets.

## Gates

- Every gate returns exit code 2 on failure (usage errors 64; other codes: `dozo/docker/README.md`).
  Do not weaken, skip or bypass a gate to get green.
- Fix the cause. If a gate is wrong, change the gate in `dozo/` and say so.

## Design

- The design reference lives in `dozo/design/`. Read it before any UI change.
- Style direction: dark, monochrome, minimal, lively bot characters. No dense or decorated UI.
- Theme tokens live in `dozo/theme/`.

## Recurring mistakes

- 2026-11-17, a leak-gate row with a free part (a directory, a variable, a host) swallowed the old
  name inside it and passed a path that carried the name twice. Correct way: a new or widened row
  gets a `no` sample with the name in every free part before it is trusted.
- 2026-11-17, a fix was reported closed while an older definition of the same function, left later
  in the script, still ran. Correct way: after editing a shell function, count its definitions
  (`grep -c '^name()'`) and prove the fix with a case the old code fails.
- 2026-11-18, `make qa` in a fresh git worktree failed at `up` with a database password error: the
  worktree wrote its own `dozo/.stage/dozo.env`, while the `dozo_*` volumes belong to the checkout
  that first started the stack. Correct way: run it with `DOZO_STAGE_DIR` set to that checkout's
  `dozo/.stage`; never reset the volumes to get past it.
- 2026-11-18, a dev server for screenshots was run from the shared `dozo-qa-deps` volume, and
  another checkout's unit run synced its own tree into it mid-run, so the pages shown were not this
  branch's. Correct way: copy the volume to one of your own first, check a string of your change in
  the served file, and remove the copy afterwards. A Docker bind mount from `/tmp` arrives empty
  (the VM does not share it): mount from the checkout or pass the script on stdin.

- 2026-11-19, a change to how the supervisor creates Docker networks was verified on the local
  daemon only (Docker 29) and broke every computer start on the live host (Docker 28), which
  reports a network differently. Correct way: a change to what the supervisor sends Docker or reads
  back is also run against the live host's Docker version in a throwaway `docker:<version>-dind`,
  through the upstream code that reads the result (here the egress probe), before the PR.
- 2026-11-20, the desktop app (`dozo/desktop/src/device_run.rs`) copied upstream's `/home/rakazo` as
  the server's name for a computer's home; files under `dozo/` are not branded, so it never became
  `/home/dozo` and commands sent there were refused. Correct way: a fork file that repeats a value
  the brand step renames writes the renamed value, and a test sends what the branded server sends.

- 2026-11-21, fork SQL read a `timestamptz` and compared a `timestamp` column with
  `CURRENT_TIMESTAMP`; it passed in UTC and broke on a local server whose Postgres took the Mac's
  zone (a quiet-hours hold was never let go). The database client reads a `timestamptz` in the
  session's zone as if it were UTC. Correct way: select a `timestamptz` as `col AT TIME ZONE 'UTC'`,
  send a time as `${date.toISOString()}::timestamptz`, compare a `timestamp` column with
  `CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`, and give new fork SQL a `dozo-*.postgres.test.ts` that
  `dozo/docker/postgres-tests.sh` runs green in UTC, Europe/Istanbul and America/Los_Angeles.
- 2026-11-26, the Dozo bot characters were wired into the web avatar only; the mobile app has its
  own upstream avatar (`apps/mobile/components/bots/bot-avatar.tsx`) and kept upstream's drawing
  for weeks. Correct way: a rule that changes what a shared surface shows on web gets its mobile
  counterpart in the same PR (or a stated reason why mobile differs), checked in the simulator.

- 2026-11-30, a splash colour change looked unapplied: the simulator kept the old launch picture
  across an uninstall and reinstall (SpringBoard caches it by bundle id), while the built
  `Assets.car` already held the new colour. Correct way: judge a launch screen change on a newly
  created simulator, and read the colour from the installed app's `Assets.car`
  (`xcrun assetutil --info`).

- 2026-12-08, the deploy gate timed out in olc now and then: `outage-probe.sh` ran `wait` inside
  its TERM trap, which had cut the main loop's `wait` short, and on bash 5.2 that bare `wait`
  spun forever. Correct way: no bare `wait` in a signal trap; let the trap set a flag, then stop
  the children after the loop and `wait "$pid"` for each.

Add entries as `date, mistake, correct way`. Keep at most 15. Delete an entry once a hook or test
enforces it.

## Foreign to this project

- Renaming packages, env vars, or other technical identifiers outside a reviewed rule.
- Editing upstream CI workflows. Disable them as `dozo/SYNC.md` describes.
- Committing branded output or staged copies.
- Adding a dependency for what a few lines can do.
- Hand edits to generated files such as `messages.po`.
- Refactoring or reformatting upstream files "while there".
- Placeholders replaced with invented company names, domains or addresses.

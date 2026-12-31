# Syncing Dozo with upstream (Rakazo)

## Fork model

- `upstream-main`: pristine copy of `upstream/main` (github.com/elie222/rakazo). Only ever fast-forwarded.
- `main`: ours = upstream + new files. Published, so we merge and never rebase.
- `sync/upstream-<sha>`: short-lived branch (`<sha>` is 9 characters) where `upstream-main` is merged into
  `main` for review.
- Committed: only new files (`dozo/**`, `Makefile`, `.github/workflows/dozo-*.yml`, `dozo-*` source files).
  No upstream file is edited, except the marked block at the top of the root `README.md` and three
  issue forms the fork replaces whole (`.github/ISSUE_TEMPLATE/config.yml`, `bug.yml`, `self-host.yml`).
- Fork-only source files inside upstream directories are named `dozo-*` (under `apps/` and
  `packages/`). `sync.sh` lists how many there are and refuses to run (exit 2) if upstream ever ships a
  `dozo-*` file of its own. An upstream merge cannot delete or overwrite ours because upstream does not
  have them. The few upstream files they hook into are reached only by anchored rules in
  `dozo/brand/brand.json`.
- Applied at build time, never committed: the Rakazo-to-Dozo rename (`dozo/docker/README.md`,
  `dozo/brand/README.md`).

**Fork health** = the number of upstream files that our tree edited, deleted or retyped, compared with
the merge base with `upstream-main`, leaving out `dozo/`, `Makefile`, the marked block of `README.md`
and the three issue forms (a deleted one counts).
Added files are ours and do not count. One computation, `gate.sh upstream-edits <base> [tree]`, serves
`make olc` (working tree against the merge base with the fresher of `upstream-main` and
`origin/upstream-main`; it fails above 0 and lists the files) and `sync.sh` (the merge result against the upstream commit it contains; it prints the count and
warns above 0 without failing).

## Upgrading installations with browser sign-in on mobile

Before upgrading a server with browser-based single sign-on, distribute the matching mobile
client. It sends a challenge and exchanges the one-time code using its verifier. Older clients
expect a session cookie in the app link and cannot complete a new browser sign-in or browser
reauthentication with this server. Existing sessions, password and email code sign-in still work.
Keep the server on its previous version until affected users can update. Never put a session
cookie back in the app link.

### Access keys and board imports

Changing a password, revoking the other sessions or ending sessions as an operator now
revokes the account's personal access keys permanently. Closing an account also revokes
its keys. After reactivation, create new keys for the integrations you still use.

On the first upgrade, the worker imports tickets and comments into Collections. Keep the
old tables until the previous writers have stopped. Restart the new worker after the last
old writer exits if it edited a ticket during the rollout. The worker updates an unchanged
copy in place. If someone also edited the Collection record, both versions remain as
separate records. Check the result before the [next deployment](deploy/README.md#backups).

## Prerequisites (once per clone)

```
git remote add upstream https://github.com/elie222/rakazo.git
git fetch upstream main
git branch upstream-main upstream/main
```

`make olc` fails without the `upstream-main` ref, locally and in CI, and `sync.sh` refuses to run
without the `upstream` remote and the branch. For CI, origin also needs `upstream-main`: push it once
(`git push origin upstream-main`). `dozo-gate` fails when origin has none.

## Procedure

1. `dozo/sync.sh --dry-run` shows range, commit count, predicted conflicts and fork health. It needs no
   clean tree and changes no branch, index or file; its `git fetch` does update the remote-tracking ref
   `refs/remotes/upstream/main`. It exits 2 when it predicts conflicts.
2. `dozo/sync.sh` (clean tree required). It fetches, fast-forwards `upstream-main`, creates
   `sync/upstream-<sha>` from `main`, merges with a merge commit, then runs `make qa` (its first step is
   `make olc`). `--fast` runs only `make olc`. With a Makefile, a missing `make` or a missing target (`qa`, or
   `olc` with `--fast`) fails the sync (exit 2); a tree without any Makefile has no gates and gets a
   notice. It never pushes and never touches `main`. On success you are left on the sync branch.
3. Review the branch, push it, open a PR into `main` (`dozo-gate` runs on it), merge with a merge
   commit. Never squash or rebase: that would re-apply upstream's commits as new ones.
4. CI does the same monthly, on GitHub runners only: `.github/workflows/dozo-sync.yml` runs on the
   1st of each month at 05:37 UTC and on manual dispatch (input `fast`, default true; the scheduled run always passes `--fast`, so
   it runs `make olc` only). Three jobs:
   - `merge` runs `sync.sh` with a read-only token and no secret. When `main` already has upstream's
     tip, or an open `upstream-sync` pull request already carries it, it stops there.
   - `agent` runs only when the merge is clean and the gate fails. An OpenCode agent on DeepSeek
     (`dozo/sync-agent/prompt.md`, CLI version pinned in the workflow) fixes the branch as "When it
     fails" says and commits; then `make olc`, `make qa`, `dozo/docker/postgres-tests.sh` and
     `dozo/docker/upstream-tests.sh` on the committed branch decide (two rounds at most), the same
     gates the pull request requires. It holds only `DEEPSEEK_API_KEY` (environment `sync`, `main`
     only) and a read-only token: it cannot push. Its commits go to the next job as a git bundle.
   - `publish` calls no model. `dozo/sync-agent/check.mjs`, run from `main`, refuses a branch that
     is not the clean merge of `main` and upstream plus commits to fork files (`dozo/**`, `dozo-*`
     under `apps/` and `packages/`, a new fork migration `<timestamp>_dozo_<name>/migration.sql`;
     never `.github/`, the `Makefile`, an upstream file or a migration that was there before): such
     a branch is not published and the run fails. Its exit code alone decides. Otherwise it lists
     every change beyond a pure re-anchor of the brand rules: each file other than
     `dozo/brand/brand.json` (a review ledger, a test, fork code, a new migration) and each rule
     added, dropped, changed in the lines it puts in, or re-anchored where it reads like sign-in,
     authorization, approval, limits, billing, tenant isolation, the sandbox or a secret. Then it
     fast-forwards `upstream-main` on origin (no `--force`), force-pushes the sync branch, creates
     the label `upstream-sync` if missing, closes older open pull requests with that label
     (deleting their branches) and opens or updates the pull request with that list under
     "Changed beyond the brand rules", always with auto-merge (`gh pr merge --auto --merge`, a merge
     commit, never squash or rebase).

   The pull request merges once the required check on `main`, "olc, brand leak gate and fork unit
   tests" from `dozo-gate`, passes; a failing gate leaves it open, and when the agent's own gates
   still failed the run fails and says so. The merge is a push
   to `main`: `dozo-deploy` deploys it after the full gate when the repository variable
   `DOZO_AUTO_DEPLOY` is `on` (`dozo/deploy/README.md`, Automatic deploy), and nothing is deployed
   otherwise. Interface text upstream adds without a Turkish translation does not hold the merge:
   `dozo-gate` lists it in the issue labeled `turkish-queue`. A conflict, or an agent that commits
   nothing, publishes nothing and fails the run. It needs:
   - the repository secret `DOZO_SYNC_TOKEN` (workflows scope; upstream changes `.github/workflows`),
     used only by `publish`;
   - the environment `sync`, limited to `main`, with the secret `DEEPSEEK_API_KEY`;
   - auto-merge allowed in the repository settings, and the check above required on `main`;
   - `upstream-main` on origin (see Prerequisites);
   - optionally the repository variable `DOZO_UPSTREAM_URL`, the upstream clone URL (default
     `https://github.com/elie222/rakazo.git`).

   The workflow grants no `GITHUB_TOKEN` permission by default (`permissions: {}`); `merge` and
   `agent` read only, checkout never keeps a token in `.git/config` (`persist-credentials: false`),
   and `publish` passes `DOZO_SYNC_TOKEN` explicitly. `dozo-gate` has `contents: read` only.
   The agent reads upstream's text, so it is treated as untrusted. Its job's own gate result decides
   nothing; what holds the merge is the check above and the required `dozo-gate` check, so that
   check must stay required. Only the agent gets the key, not
   the gates after it: it could leak its own DeepSeek
   key (cap the key's spend at the provider), but nothing it writes reaches `main` without the check
   above and `dozo-gate`.

   What `dozo-gate` runs on the PR is in `dozo/README.md` (Status and known limits).

   The releases follow the sync: `dozo-desktop-auto-release` on the 3rd and `dozo-mobile-ios` on
   the 4th build only when an upstream sync merged since their last release tag (`desktop-v*`,
   `ios-v*`); otherwise their run ends green and says so. A run started by hand does not wait.

## Exit codes of sync.sh

| Code | When |
| --- | --- |
| 0 | `--help`; main already contains upstream (nothing to merge; `upstream-main` is fast-forwarded unless `--dry-run`); a clean `--dry-run`; a clean merge whose gates pass |
| 1 | unknown flag; not in a git repository; no `upstream` remote; no `main` or `upstream-main` branch; dirty tree (real run); `main` and upstream share no history; fork health cannot be computed; `sync/upstream-<sha>` already exists; `git merge-tree` failed (dry run); the merge failed without conflicts (git's message is printed, branch removed). A failing `git fetch` ends the script with git's own status (128) |
| 2 | `upstream-main` is not an ancestor of `upstream/main` (upstream rewrote history; stop and investigate); upstream ships a `dozo-*` file; `--dry-run` predicts conflicts; a real merge conflicts (merge aborted, branch removed, you are back on your branch); a gate fails or cannot run: no `make`, no `qa`/`olc` target (**branch kept** for inspection, not pushed) |
| 129, 130, 143 | SIGHUP, SIGINT, SIGTERM. Before the merge commit exists the half-made branch is removed and you are back on the original branch ("stopped early"). During the gates the branch stays |

In every case after the fast-forward, `upstream-main` stays at the new tip, including after a conflict.
The script runs the gates with `DOZO_QA_STEPS`, `DOZO_SKIP_BRAND`, `DOZO_UPSTREAM_REF`,
`DOZO_STAGE_REF`, `DOZO_UNIT_SRC`, `DOZO_COVERAGE_MIN`, `DOZO_BRAND_COVERAGE_MIN` and
`DOZO_MIN_FORK_TESTS` unset, so a "partial" or weakened verdict cannot pass here.

## When it fails

**Merge conflict.** Reported only when git left unmerged paths. The script prints git's output,
aborts the merge, removes the sync branch and lists the files. Conflicts are only expected in files we
own. If an upstream file conflicts, someone committed an edit to it. Do not resolve it on the sync
branch: find the edit (`git log main -- <file>`), move the change into a new file or into the codemod,
revert the edit on `main`, run the sync again.

The three issue forms are the exception: they conflict whenever upstream changes one, and ours always
wins. `sync.sh` cannot resolve it, so merge by hand on a `sync/upstream-<sha>` branch
(`git merge --no-ff upstream-main`), keep our side (`git checkout --ours -- .github/ISSUE_TEMPLATE/config.yml
.github/ISSUE_TEMPLATE/bug.yml .github/ISSUE_TEMPLATE/self-host.yml`, then `git add` them), commit and
run `make qa`. `make olc` fails if one of them names upstream afterwards.

**Brand leak or anchored-rule mismatch** (`dozo-gate` or `make qa` fails at `brand`). Upstream changed a
file the codemod depends on. Run `dozo/docker/build.sh stage` then `brand` and read the output: a leak
lists file and string; a rule mismatch names the rule whose anchor no longer matches. Fix it in
`dozo/brand/brand.json` (or the rule code), never in the upstream file. Commit the fix on the sync
branch, re-run `make olc` and the gate, then merge.

**Threads owner guard** (`make olc` fails at `threads owner guard`). An extra chat of a bot is a
thread with no owner column set: the fork relaxed upstream's `threads_owner_chk` to "at most one
owner" and checks the rest with the `dozo_threads_owner`, `dozo_threads_chat_keeps_no_owner` and
`dozo_bot_chats_consistent` triggers (`20270113120000_dozo_bot_chats`, last redefined in
`20270226000001_dozo_bot_chats_side_chat_owner`). Upstream's migrations
interleave with the fork's by date, and on a live server a new one runs after the fork's already
applied, and the Postgres tests only see the final state: they do not catch this. `dozo/db/threads-owner-guard.mjs` therefore fails on every
upstream migration that names `threads_owner_chk` or adds, drops or renames a column of `threads`
and is not in `dozo/db/threads-owner-reviewed.txt`. Read each one:
- it restores "exactly one owner" or validates the check: live extra chats make it fail on deploy.
  Do not merge the sync until a fork migration keeps the check relaxed before it runs (a fork
  migration dated before it, or the check redefined so the upstream statement is a no-op);
- it adds an owner column: the triggers' `num_nonnulls(...)` lists do not count it. Add a fork
  migration that redefines the three trigger functions and the `WHEN` conditions with it;
- anything else (an ordinary column): nothing to do.
Then add its name to `dozo/db/threads-owner-reviewed.txt` and commit that on the sync branch.

**Thread bot guard** (`make olc` fails at the thread bot guard). A bot's extra chat is a thread
with no `botId`; anchored rules ("bot chats:" in `dozo/brand/brand.json`) give it its bot wherever
upstream reads a chat's bot from the thread for a turn, a summary, memory, search or a notice.
`dozo/db/thread-bot-guard.mjs` fails on every upstream source line that reads `thread.botId` or
`t."botId"` and is not in `dozo/db/thread-bot-reviewed.tsv` (lines are compared by their text, so a
line that only moves passes and an edited one counts as new). It is a watchman, not a proof: it
does not see a read through destructuring (`const { botId } = thread`), a `select: { botId: true }`
whose result is read under another name, or SQL with another table alias, so a sync that changes
how runs, summaries, memory, search or notices load a chat still needs a read. Read
each: where it decides something about the chat it is in, add a rule that reads the extra chat's bot
(`withDozoChatBot`, `DOZO_CHAT_BOT` from `@rakazo/db`) and a test in an extra chat; where it is about
the bot's main chat only, nothing to do. Then run `node dozo/db/thread-bot-guard.mjs --write` in the
Node image and commit the list on the sync branch.

## Upstream's GitHub workflows

Status: not done (what is published: `dozo/README.md`, Status and known limits). Upstream's
workflows are present and enabled in the tree. Do this before anything runs on GitHub: turn Actions off for the new repository (Settings > Actions >
General) before the first push, disable the workflows below in Settings > Actions (or
`gh workflow disable <file>`), then turn Actions back on. Do not delete the files: deleting upstream
files causes modify/delete conflicts on every sync. Disabled workflows keep merging cleanly. Keep
`dozo-gate.yml` and `dozo-sync.yml` enabled.

Upstream ships 36 workflows, listed in `dozo/upstream-workflows.txt`. A new upstream workflow
arrives enabled and would run on the first push, so `make olc` fails (exit 2) on any file under
`.github/workflows` not named `dozo-*` and not in that list, naming it. Sort the new one into the
groups below, disable it the same way before the sync branch is pushed, then add its name to the
list. A removed one: delete its name.

Safe to leave on (no secrets, no publishing):
- `computer-replay.yml`: path-filtered runtime tests on a stock runner.
- `formal-models.yml` verifies the formal models on a hosted runner with read-only access on relevant pull requests or manual dispatch.
- `protected-browser.yml`: path-filtered browser-image tests on a stock runner; builds images locally only, no secrets, publishes nothing.
- `topology-verification.yml`: manual only, no secrets.
- `test-suites.yml`: reusable only (`workflow_call`), no secrets; nothing starts it while `ci.yml` is off.
- `pr-metadata-request.yml`: on every pull request, one job with no permissions that echoes a line; its end starts `pr-metadata.yml`. No secrets. Keep both on or both off.
- `pr-metadata.yml`: started by `pr-metadata-request.yml`; from the default branch's code it checks the title, the `## What`, `## Why`, `## Changes`, `## Tested` sections and the absence of local paths and email addresses (`scripts/checks/pr-metadata.mjs`), and writes the verdict as a commit status. No secrets, never runs the pull request's code. Not a required check.

Must disable:
- `ci.yml`: on main it publishes images to ghcr, can deploy over SSH (`PRODUCTION_DEPLOY_ENABLED`), pushes EAS updates.
- `publish-server-image.yml`: publishes ghcr images under our repository name on `v*` tags and from ci.
- `release-desktop.yml`: builds signed desktop releases on tags, needs Apple signing secrets.
- `release-mobile.yml`, `release-android-apk.yml`, `release-google-play.yml`: store and release uploads, need EAS/App Store/Play secrets.
- `publish-cli.yml`: manual only; publishes the upstream CLI package to npm through upstream's trusted-publisher setup, which this repository does not have.
- `preview-deploy.yml`, `preview-cleanup.yml`: deploy and delete Fly.io preview apps with upstream's Fly token.
- `translation-catalogs.yml`: pushes a branch and opens a PR with `GH_DEPENDENCY_UPDATES_PAT`.
- `weekly-dependencies.yml`: pushes commits and PRs with that PAT and calls Codex.
- `weekly-disposable-domains.yml`: every Monday and manual; pushes a branch and opens a PR with the refreshed disposable email domains, with that PAT.
- `model-catalog-bump.yml`: pushes commits and PRs with that PAT.
- `pr-screenshots-manual.yml`: manual only; calls `pr-screenshots.yml` with the same PAT, agent and S3 secrets.
- `pr-screenshots.yml`: bot commits with the PAT, runs Codex or Claude, needs `CLAUDE_CODE_OAUTH_TOKEN` and S3 secrets.
- `issue-triage.yml`: needs `CLAUDE_CODE_OAUTH_TOKEN`, labels issues automatically.
- `nightly-verification.yml`, `playwright.yml`, `publish-playwright-report.yml`, `publish-playwright-history.yml`: need S3 secrets; the first runs nightly and would fail, the last is reusable only.
- `exploratory-qa.yml`: weekly and manual; runs an agent with `MODEL_API_KEY` and opens issues. Off by itself while the variable `EXPLORATORY_AGENT_ENABLED` is unset.

Irrelevant (disable to save runner minutes and noise):
- `preview-build.yml`: builds an image only `preview-deploy.yml` consumes.
- `desktop-macos-screenshot.yml`, `mobile-android-screenshots.yml`: desktop/mobile are out of phase 1.
- `mobile-ios-simulator.yml`: unsigned iOS Simulator build of upstream's unbranded app on pull requests that touch the mobile app or the lockfile. The Dozo build has its own, `dozo-mobile-ios-sim`, on the same hosted `xcode-27` image.
- `dependency-security.yml`: `pnpm audit` on pull requests that touch the lockfile and nightly; the nightly half scans images published under this repository's name on ghcr, which do not exist. No secrets.
- `security.yml`: dependency review and CodeQL on every pull request, on main and nightly. No secrets; it writes code-scanning results. Re-enable it if we want upstream's scanning on our pull requests.
- `replay-ui.yml`: on pull requests that touch the chat's files, renders the same messages on both revisions of upstream's unbranded web app and keeps the pictures as an artifact for `pr-screenshots.yml`, which is off. No secrets.
- `review-bot.yml`: hands off between Qodo/CodeRabbit/Greptile, which we do not use.

If we later want upstream's tests back, re-enable `ci.yml` only after removing its publish/deploy
paths in a way that survives merges (for example repository variables), not by editing the file.

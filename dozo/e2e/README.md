# Dozo e2e

A Playwright suite for what the fork changes, run against the branded Docker stack. It crawls the
whole web app (every route, settings section, overlay and onboarding step the app's source lists)
and scans every screen it reaches for the upstream name, upstream links and copied text.
Upstream's own web e2e (`apps/web/e2e`) is left to CI and is not touched or run here. This suite is
not part of `make qa`. In CI it runs in three places: the `inventory` project (`inventory.sh`, no
stack and no browser, seconds) on every pull request in `dozo-gate`, the `setup` project on upstream
sync pull requests in `dozo-e2e-setup`, and the whole suite every night in `dozo-e2e-nightly` (also
on demand: Actions, run workflow). A red night opens or updates the one issue labelled
`e2e-nightly`; the next green night closes it.

## Run

```
make up        # the stack must answer 200 at the base URL (below)
make e2e       # exit 0 pass, 2 on anything else
```

Host: `bash`, Docker, `curl` and the standard shell tools (`sed`, `awk`, `grep`, `find`, `ps`,
`mkdir`). No Node or Playwright on the host; nothing is installed. The stack must be up with its
api container of the compose project `dozo` (found by its labels; the script reads its network and probes the model stub from it), and the
stage it was built from must be complete (`stage.complete` and `src/apps/web/src/App.tsx`), because
the inventory check reads the branded web source from it.

Exit 2 covers every failure: no `docker` or `curl`, another run in progress, a missing stage, an
unreachable stack, no running api container, the model stub not starting or not reachable from the api, a
failed `npm install`, zero tests run, a failed test, a declared key nobody visited, or an interrupt.

`run.sh`:
1. takes the lock `${TMPDIR:-/tmp}/dozo-e2e-<uid>.lock` on the host: a directory made with `mkdir`
   (atomic) that holds `owner`, the pid and start time of the run. A second run while the owner is
   alive is refused (exit 2). A lock whose owner is gone, or whose pid now belongs to another
   process (the start time differs), is taken over; two runs that find the same stale lock still
   start exactly one, and a lock with no owner file is taken over after 2 seconds. The lock code is
   shared with the stage lock (`dozo/docker/lock.sh`). A directory of another user at that path is refused. It is removed when the
   run ends, also on INT and TERM. A `.takeover.*` directory next to it is left only if a run died
   in the middle of a takeover: remove it.
2. starts `model-stub.mjs` (below) in a throwaway `node:24.24-slim` container (`DOZO_NODE_IMAGE`) on the
   stack's network;
3. runs the official Playwright image `mcr.microsoft.com/playwright:v<version>-noble`, where
   `<version>` is the first `@playwright/test` version in `apps/web/package.json` (upstream's pin; the
   suite's own `package.json` pins nothing). It mounts the suite and the staged web source read-only,
   installs `@playwright/test@<version>` inside the container and runs Playwright;
4. at the end, pass or fail, removes its containers (label `dozo.run=e2e-<pid>`: `dozo-pw-e2e-<pid>`,
   `dozo-e2e-model-<pid>`, `dozo-e2e-npm-<pid>`), empties `dozo/e2e/.out/` (the directory stays;
   it is also emptied at the start) and removes `dozo/e2e/node_modules`.

The installed modules and npm's download cache live in the Docker volume `dozo-e2e-npm`, nothing on
the host: modules in `mods/<hash of the package spec>`, so a new Playwright version installs into a new
directory and other ones are removed. Drop everything with `docker volume rm dozo-e2e-npm`. If the
volume cannot be set up the run goes without a cache.

Options:

| Variable | Default | Meaning |
| --- | --- | --- |
| `DOZO_E2E_BASE_URL` | `http://127.0.0.1:<port>` | Where the stack answers. `<port>` is, in order: `DOZO_WEB_PORT` in the stage's `dozo.env`, then `DOZO_WEB_PORT` in your shell, then 5173 (the env file wins, as for the build) |
| `DOZO_STAGE_DIR` | `dozo/.stage` | The stage the stack was built from |
| `DOZO_NODE_IMAGE` | `node:24.24-slim` | Image of the model stub |
| `DOZO_E2E_KEEP` | off | `1` keeps `.out/` (traces, screenshots, `results.json`, the coverage JSON) |
| `DOZO_E2E_ARGS` | empty | Playwright arguments, for example `--project=crawl-light` |
| `DOZO_E2E_SUITE` | this directory | Another suite directory |
| `DOZO_E2E_REUSE_DIR` | unset | Development: a directory with `auth.json` and `world.json`; skips the sign-up |

`run.sh` itself sets `DOZO_E2E_OUT`, `DOZO_E2E_SRC`, `DOZO_E2E_MODEL_URL` and the
`DOZO_E2E_VERIFY_*` variables inside the container; do not set them. For `flows/verify.spec.ts`
run.sh signs up an account only that run uses (HTTP 200 on both kinds of stack) and makes the two
verification links its mail would carry (one valid, one expired: the link's token and the result
page's mark), signed inside the api container with the api's own secret, which is never printed or
written.

Two kinds of local stack, and the suite runs on both. Without a mail provider (plain `make up`) a
password sign-up opens a session at once and a second sign-up for an address is refused (422). With
the email emulator (`DOZO_EMAIL_EMULATOR=1 make up`, mail readable at `/api/dev/emails`) the sign-up
form asks for a name and an address and then a code (no password), which `signUpThroughForm` reads
from the mail; a password sign-up through the API opens no session (`token: null`) and an
unverified account cannot sign in with its password: `newAccount` finishes through the mail's link
(opened in the same browser, which holds it) and then the password. Each spec that depends on the kind reads
the server's own `capabilities.emailCode` and asserts what that kind does; one that cannot run on
a kind skips with its reason (`flows/signup-verification.spec.ts` needs mail,
`flows/verify.spec.ts`'s reminder scenario needs a session without it).

The app only accepts its configured origin (`127.0.0.1:<port>`), so the browser must see that name.
The browser container joins the stack's network and a TCP forwarder inside it relays
`127.0.0.1:<port>` to the stack's `web:5173`. Not on the host's network: Chrome there drops its
requests in flight whenever a computer container adds or removes an interface (`ERR_NETWORK_CHANGED`).
Through the forwarder a document request occasionally stalls, so navigations retry (`gotoStable` in
`ui.ts`).

## The model

A user cannot leave onboarding without a connected model, and no real model or key is used.
Upstream's emulator (`packages/testkit/src/model-emulator.ts`) is not usable standalone: it is a
TypeScript module of a pnpm workspace, it answers only `POST /v1/chat/completions`, it has no
`/v1/models` (the connect form lists the models from it) and it fails any request that is not the
next scripted step, while a bot also makes background calls. So `model-stub.mjs` (Node built-ins
only; tested by `model-stub.test.mjs`, which `make olc` runs) lists one model and answers every
completion with one canned reply, streamed. The setup project connects it through the real
onboarding step as an "OpenAI-compatible" server, so the real connect flow is exercised and the
worker's greeting comes from it. Its address is a private IP literal (the app refuses a hostname
that resolves to a private address).

## Structure

- `playwright.config.ts`: one worker, no retries, `forbidOnly`; 90 s per test, 15 s for assertions
  and actions, 30 s for navigations; trace, screenshot and video kept on failure; reporters `list`,
  JSON (`.out/results.json`) and `coverage-reporter.ts`. Projects:
  - `setup` (`auth.setup.ts`): signs up once, connects the model, seeds two bots, saves the session
    (without the stored appearance, so each crawl project sets its own theme).
    Its teardown is `roundtrip`.
  - `crawl-light` and `crawl-dark` (`crawl.spec.ts`, `local-models.spec.ts`, `look.spec.ts`): the same
    surfaces in both themes, using the saved session; they depend on `setup`.
  - `roundtrip` (`roundtrip.spec.ts`): runs last even after failures; signs in and out, which ends the
    saved session, and checks the stored keys were not corrupted by the rename.
  - `inventory` (`inventory.spec.ts`): the inventory check and its own tests, no browser session.
  - `scanner` (`scanner.spec.ts`): tests the scanner against planted names.
  - `web-manifest` (`manifest.spec.ts`): the favicon and web manifest are served and branded.
  - `flows` (`flows/*.spec.ts`): the scenarios (below); depends on `setup` only.
  - `look.spec.ts` checks the Dozo look where the app shows it: the theme file is loaded and follows
    the appearance, bots are drawn as Dozo characters (sidebar, chat, bot panel, sign-in), the hooks
    of `dozo-shell.css` still match (pills, wordmark, pattern, tinted row), and a first visit is dark.
    Every crawled surface also fails when it shows an element of upstream's avatar drawings
    (`UPSTREAM_AVATAR_ART` in `fixtures.ts`).
  - `local-models.spec.ts` checks that the local-model panel shows on the stack, which may reach this
    computer, says what it found there, and that the upstream form still works.
- `surfaces.ts` + `surfaces/*.ts`: the crawl as data. A surface is a `name`, a `group`, `covers`
  (inventory keys) and `reach(ctx)`; `ctx.scan(label)` scans the current state. Optional: `once` (light
  theme only, it creates data), `slow` (longer timeout), `signedOut` (starts without a session),
  `blankByDesign` (a reason; the screen renders nothing on purpose, so the content floor skips it),
  `expect5xx` (server errors the surface is expected to meet, each with its reason; `mustOccur` fails
  the surface the day the defect is gone). The known first-start defect on macOS (`dozo/README.md`,
  Status and known limits) is one such entry, without `mustOccur`: it does not happen on Linux.
- `scan.ts`: what is scanned for `rakazo`, `getrakazo`, `elie222` and two upstream identifiers, the
  Discord invite code `RWwKa2Sn7h` and the App Store id `id6801531099` (any capitalisation): document
  title, visible text, hidden text, `alt`, `title`, `aria-label`, `aria-description`, `placeholder`,
  `aria-placeholder`, `href`, `src`, `action`, meta tags, input and textarea values (not passwords), and
  text recorded while the test ran: toasts, dialogs, menus, tooltips, strings written to the
  clipboard, URLs passed to `window.open`, and downloaded files (name and bytes, under 20 MB).
  Outgoing link hosts are listed in the report. Allowed:
  - the documented attribution phrases ("fork of Rakazo", "Based on Rakazo", "forked from Rakazo"),
    anywhere;
  - the deliberate identifiers (`@rakazo/*`, `RAKAZO_*`, `x-rakazo-*`, `rakazo://`), only inside
    carriers a person does not read (`href`, `src`, `action`, `meta[...]`, a URL passed to
    `window.open`). Never in the title, visible or hidden text, input values, `alt`, `title`,
    `placeholder` or `aria-*` attributes, toasts, the clipboard or downloads.
- `inventory.ts` + `inventory.spec.ts`: read the router (`App.tsx`), `SETTINGS_SECTIONS`,
  `OVERLAY_KEYS` and the onboarding steps from the app source and FAIL when one is neither covered
  by a surface nor in `SKIPS` (`surfaces.ts`) with a reason, or when `surfaces.ts` names one the
  app no longer has. That is what keeps "everywhere" true after an upstream merge.
- `fixtures.ts`: what makes a visit count. After `reach`, every `route:<path>` key the surface
  declares must have been shown: some URL the page had during `reach` matches the route pattern
  (`:param` is one segment, `:param?` optional, `*` anything; `matchesRoute` in `logic.ts`). A
  surface whose route redirects names where it ends with `landsOn: { "route:/": { path, reason } }`
  (the pattern is accepted in addition to the key's own; used for the signed-out root and the app
  root). Settings sections and overlays are not checked by the runner: their `reach` already
  asserts a marker (`data-settings-section` in `openUserSettings`, the overlay's close button), but
  the surfaces end in other states, so one generic check would be wrong. The app's last-resort
  error screen must not be showing; the screen must show at least 10 characters of text (it waits up to 5 s for the app to
  draw before failing with the count); the title must contain "Dozo"; no server error (5xx) may occur
  except those a surface expects; and the scan must find no leak.
- `coverage-reporter.ts`: prints the coverage table at the end of every run: per surface (visited in
  light and dark, strings scanned, brand hits), per inventory key, totals, brand leaks, server
  errors seen, outgoing hosts, and what cannot be reached and why (`NOT_REACHABLE`). A key that a
  surface declares in `covers` but that no surface visited FAILS the run; this is only checked when
  every surface ran, so a filtered run (`DOZO_E2E_ARGS`) is not judged on it. The decision itself
  is `declaredKeysVerdict` in `logic.ts`.
- `logic.ts` + `logic.test.mjs`: the pure decisions above (route matching, the missed-route check,
  the coverage verdict), with no imports. Node's test runner checks them offline; `make olc` runs
  every `dozo/e2e/*.test.mjs`. The reporter and the runner themselves need Playwright and run only
  in `make e2e`.

## Scenarios (`flows/`)

The crawl proves every screen opens and carries no upstream name; the scenarios in `flows/*.spec.ts`
prove the features work. Project `flows` (depends on `setup` only), light theme, the setup's account unless a
scenario makes its own (`flows/accounts.ts`: `newAccount`, the admin's `adminBrowser`). Every
scenario (`flows/flow.ts`):

- fails on a console error, an uncaught page error, a request that failed (not one the page
  dropped itself, nor `ERR_NETWORK_CHANGED`: the browser shares the host's network, which changes
  whenever a container on the machine starts or stops) or a 4xx/5xx answer, unless the scenario allows
  that exact answer with a reason (`guard.allow`). A known defect is allowed with a reason that
  starts with `FINDING:`, so it is listed, not hidden;
- saves its last screen to `dozo/.stage/e2e/shots/<project>--<title>.png` (run.sh copies it out
  before it empties `.out/`);
- waits for conditions, never a fixed time, and puts back what it changed (a quota, an announcement,
  the approval mode), so three runs in a row start the same.

The admin: build.sh writes `RAKAZO_ADMIN_EMAILS=admin@dozo-e2e.test` into a stage's env file that
names no admin; run.sh signs that address up through the auth API, marks it verified in the
database and passes it to the container (`DOZO_E2E_ADMIN_EMAIL`/`_PASSWORD`, a local test account).
A stack started before that change needs `make up` again. run.sh also clears the auth rate limit's
rows, so repeated runs are not refused (only on this local stack).

The model stub calls a tool when the newest user message holds `[e2e-tool:<name> <args>]` (args as
JSON or `b64:<base64 JSON>`) and the request offers that tool, then answers its result with a fixed
line; the chat scenario uses it for a tool call that waits for the owner's approval. `[e2e-slow:<seconds>]`
holds the answer back that long (at most 300), so a bot stays busy while the queue scenario puts work
in line behind it.

There is no payment provider on this stack: billing's server answers are faked in the browser from
the server's own plans (`fakeBilling`, prices and whether each is offered and on sale read
from `dozoAdmin/plans/list`, never written in the suite); a plan not on sale is offered as coming soon,
as the server marks it, and a checkout is recorded and answered with the `?billing=canceled` return. Free access
grants exist only on a billing server, so the account reports billing (`reportBilling`) and the four
calls are answered in the browser too; without billing the admin page does not list the section.

## Coverage

What is checked where, per surface. "crawl" = opened and scanned (`surfaces/`), "flow" = a scenario
does the feature end to end (`flows/`), "flow (faked)" = a scenario with the server's answer faked
in the browser because this stack lacks the provider, "live" = `make canli` only. 66 inventory keys
(routes, settings sections, overlays, onboarding steps; the inventory check fails on a new one) plus
the features below: 42 surfaces in the table, 40 checked, 2 not (each row is one surface).

| Surface | Scenario | Status |
| --- | --- | --- |
| Sign-up | real form, Turkish; lands on the model step (with mail: the "Check your email" screen, the mail's link, the password) | flow |
| Sign-up asks for the mailbox | with mail: no session, an unverified account's password sign-in is refused with the verification line and a new mail, the link then the password verifies and keeps the password; a code sign-in verifies but drops the password; no sign-in or sign-up answer tells an address from a new one | flow (mail stack) |
| Sign-in / sign-out | sign out from the account menu, sign in again | flow |
| Account deletion | a wrong password is refused with a line; the right one deletes and signs out; the address then signs in like an unknown one | flow |
| Sign-in errors | wrong password; address already registered (without mail: the Turkish line; with mail: the same "Check your email" screen) | flow |
| Forgot / reset password | request (this stack says recovery is not configured), an unknown token's new password refused with its line | flow; live (form) |
| E-mail verification | (no-mail stack) the reminder line, a real link → verified, a second click still verified, the line gone, signed out → still verified and sign-in filled in; expired link → address filled in, new link asked (no mail: the server's refusal shown); unreadable link; a hand-made result address claims nothing; (mail stack) the expired link's new mail goes out and the page says to whom | flow (mail capability faked without mail) |
| Live: trial account | its sign-in with the standing account, and the sign-up form for its address (asks for the mailbox, or still the old line) | live |
| Onboarding: model step | connect the offline model (setup); every provider's form | crawl; setup |
| Onboarding: "Later" | new account goes on to the app with its first bot | flow; live |
| Onboarding: survey, first bot | opened | crawl |
| Chat | message, the model's reply | flow; crawl |
| Chat: tool call | the call waits on an Allow card in "ask" mode, runs after Allow, the model sees the result | flow |
| Chat: Stop | a slow reply stopped from the composer brings no answer; the next message is answered | flow |
| Chat: approval answers | Deny says so on the card; "Allow in this chat" runs the tool and lets it run again there unasked, a new chat with the bot asks again | flow |
| Chat: message actions, composer menus, slash, mention | opened | crawl |
| Bots | create, rename, delete | flow; crawl (create, panel, avatar, settings) |
| Scheduled task (routine) | create with a schedule, saved, delete | flow; crawl (editor) |
| Apps / integrations window | opens, switches category, every logo loads (live: from our own host) | flow; live; crawl |
| Skills, templates, MCP overlays | opened | crawl |
| Settings: each section | general, models, approvals, vault, memory, voice, labs, usage, organization open without error | flow; crawl (every popup) |
| Settings: Models | model roles, provider list, connection forms; live: responses counted | crawl; live |
| Settings: billing | Premium's name and the server's price beside a disabled Coming soon; no Subscribe, no Premium Plus | flow (faked); live |
| Billing: landing plan pick | an older `?plan=premium&period=year` link → Billing opens on Premium coming soon, no checkout | flow (faked) |
| Billing: `?billing=canceled` | Billing opens again, the address is cleaned | flow (faked); live |
| Billing: Premium coming soon | the disabled Turkish "Yakında" beside the plan's name and the server's price; a checkout asked for directly is refused (`plan_coming_soon`), no payment page | live |
| Plan limit: Free computer | waking is refused, the plan line and Upgrade | live |
| Plan limit: shared space | a full space refuses the upload with its line | flow (faked) |
| Waiting line | a member's long answer keeps a bot busy; the caller's routine runs and a message wait behind it: the line and its place, the list (others' work only "Queued"), stopping one's own wait by signal and from the list, another's refused, the line following the live signal with no reload and no timed read | flow |
| Computer | start from the bot panel, stop from the admin list, asleep again | flow; crawl (full window, teach) |
| Admin: members | search, plan filter, give Premium, take it back, suspend, status filter, delete | flow |
| Admin: site settings | announcement saved, a member sees the line, cleared | flow |
| Admin: plans | Premium and Premium Plus say not on sale (Premium Plus never "Free"); a quota changed and put back | flow |
| Admin: free access | create, edit, delete | flow (faked) |
| Admin: billing, funnel | counts shown, the three periods switch | flow |
| Admin: plugins | opened | crawl |
| Admin: a member is refused | `/admin` answers like an unknown address | crawl |
| Admin, live | every section opens read only (optional admin mode) | live |
| 404 | signed in and signed out | flow; crawl; live |
| Spaces, groups, invite, board, artifacts, shared pages, callbacks | opened (unknown ids) | crawl |
| Dead links | `dozo.example`, `OWNER/`, own links answering | live |
| `/assets` caching | public, a year, immutable; the HTML is not | live |
| Performance budgets | cold first paint, Apps click to window and first tile, Models responses | live (warns only) |
| Settings: updates | desktop app only | not checked |
| E-mails, voice, real integrations, passkeys, mobile | see Not covered | not checked |

## Live smoke run (`make canli`)

`CANLI_URL=https://... make canli` (no default address, so it never runs against the live site by
accident) runs `canli.sh`: the Playwright image with the same module cache, `--cpus 3 --memory 6g`,
the browser in Turkish, `canli/playwright.config.ts`. Only safe steps, limited to one standing
trial account:

- The trial account. The live server asks for the mailbox before a password sign-in, and a run
  cannot read a mailbox there, so a run cannot open an account of its own (it would leave an
  unverified orphan and a mail in the owner's inbox each time, and no bypass of the verification is
  added for it). The owner opens one account once, verifies it, and keeps its credentials outside
  the repository in a JSON file, `{"email": "...", "password": "..."}`, at
  `$HOME/.config/dozo/canli-hesap.json` or the path in `DOZO_CANLI_ACCOUNT_FILE`, mode 0600 (`canli.sh`
  warns otherwise). `canli.sh` mounts it read-only into the container, never reads it itself and
  never writes its content to a command line, a log or a report; it says only "deneme hesabı: var
  (path)" or "deneme hesabı: yok (path)". With no file every account scenario skips and its reason
  names the file's path and what its owner writes into it; `RAPOR.md` Notlar says "deneme hesabı
  dosyası yok: hesap senaryoları atlandı". A file that is there but unreadable, not JSON or without
  an address and a password fails the scenarios with a message naming the path (never a skip, never
  the content): `canli/account-file.ts`, tested offline by `canli-account.test.mjs`.
- `canli/public.spec.ts`: no account. Cold first paint of `/sign-in`, the wrong-password line, the
  reset form, the 404 page, placeholder links (`dozo.example`, `OWNER/`) and our own links on the
  public pages (each must answer), `/assets` cache headers.
- `canli/account.spec.ts`, in order: (1) "kayıt önce kod ister": on a server that mails codes, a
  signed-out browser fills the sign-up form (name and the trial account's address; no password
  field) and presses "Devam". The run sends no mail and opens no account: the one request that
  would mail the code is answered inside the browser and never reaches the server, the run asserts
  it asked for a sign-in code, that the password sign-up was never called, and that no session
  exists; the code is never entered. A server without codes keeps upstream's form, which answers
  422 "Bu e-postayla bir hesap zaten var" for the trial address. The report's Notlar says which was
  seen; anything else fails. (2) Sign-in with the trial account
  through the password form; its first run meets onboarding (survey, "Daha sonra"), later runs go
  straight to the app; the session is saved for the rest. Then, with that session: cold first paint
  of `/app`; the Apps window (time to window and first tile, every logo loaded from our own host);
  Settings → Models (responses counted); Billing and `?billing=canceled`; Premium shows as coming
  soon with the price the server's own status gives, and a checkout asked for directly is refused
  with `plan_coming_soon` (no payment page opens); Free's
  computer refusal. A failed sign-in skips the later account steps as "giriş yapılamadı", so the
  report shows the one root cause.
- No account deletion. Earlier versions of this run opened an account, deleted it with its own
  session and proved the sign-in then answered 401. The live run no longer tries to delete an
  account, because the account is now permanent and an account deletion cannot be undone on it:
  the claim "an account can be deleted from the live site and is gone afterwards" is not checked by
  `make canli`. No scenario changes the trial account's data. The global teardown
  (`canli/cleanup.ts`) only removes the run's session file; the report's "Temizlik" line says
  "kalıcı deneme hesabı, silinmedi; oturum dosyası silindi".
- `canli/admin.spec.ts`: only with `DOZO_CANLI_ADMIN_EMAIL` and `DOZO_CANLI_ADMIN_PASSWORD` in the
  environment (passed to the container by name, never written to a file or a log). Signs in and
  opens every admin section read only. No picture of member lists is kept.

Every live scenario uses the scenario fixture above (console and 4xx/5xx watch, a picture) plus a
fence (`canli/fence.ts`, used by `canli/live.ts`). Every RPC is a POST and the contracts carry no
read/write mark, so the fence lists each procedure of the namespaces it guards (`dozoAdmin`,
`dozoSiteSettings`, `accessGrants`, `marketplace`) as a read or a write; a write, `billing/portal`
or a procedure in neither list is aborted and fails the scenario ("unknown procedure ..., if it
only reads, add it to READS"). `canli-fence.test.mjs` (`make olc`) reads those namespaces from
`packages/contracts/src` and fails while any procedure is unlisted or a listed one is gone. No
payment, no ban, no admin action. A billing scenario skips itself on a server that does not bill.

The run waits for the machine's local-stack lock when the file exists (`DOZO_STACK_LOCK`, default
`/tmp/dozo-yigin.lock`, through `flock -w 7200`): another run starting or stopping containers changes
the host's network under the browser. A caller that already holds the lock sets
`DOZO_CANLI_LOCKED=1`. A navigation that still meets this machine's own network flap
(`net::ERR_NETWORK_CHANGED`, `ERR_INTERNET_DISCONNECTED`, `ERR_QUIC_PROTOCOL_ERROR`) is tried again,
at most twice; a script, style or call of the page that meets one reloads the page, at most twice per
scenario (`guardFlaps` in `canli/fence.ts`, tested offline by `canli-flap.test.mjs`). Every retry is a
line in the report's Notlar; a flap past that is left to the watcher and fails the scenario. A site
error (4xx/5xx, a timeout, wrong content) is never retried.

Output in `dozo/.stage/canli/`: `RAPOR.md`, `rapor.html`, `shots/`, `results.json`. The trial
account's session file is removed when the run ends (its password is never written there). Budgets (`canli/budgets.ts`, tested
offline by `canli-budgets.test.mjs`) only warn: the numbers come from one machine over the public
internet. The last line is `CANLI: PASS|FAIL (n senaryo)`; exit 0 or 2.

## Rate limit

The auth endpoints allow 10 credential calls per 15 minutes per address and path
(`packages/auth/src/index.ts`), and only when the api runs with `NODE_ENV=production`. run.sh clears
the stack's rate-limit rows before each run. The suite reports a 429 with its retry-after if the
limit is hit.

- Without mail (plain `make up`, production mode): the limit is on. A full run signs up more
  accounts than 10 in 15 minutes, so run.sh also clears the rows every 30 seconds while it runs. A
  run spends about fifteen sign-ups and six sign-ins (the admin signs in once, its session is
  reused). The mail-only specs skip and spend nothing.
- With the email emulator (`compose.email-emulator.yml` sets `NODE_ENV=development`): the limit is
  off. A full run there makes sixteen sign-up calls (admin, verification account, setup, five
  `newAccount`, three in `auth.spec.ts`, five in `signup-verification.spec.ts`) and about nineteen
  sign-in calls (setup, the admin, five `newAccount` that finish through the mail, three in
  `auth.spec.ts`, seven in `signup-verification.spec.ts`, the round trip). Both are over 10, so a
  mail stack must not run in production mode.
- `make canli` on the live site: one sign-up form submission (the refusal check) and up to two
  sign-ins (the wrong-password line, the trial account); no account is opened.

## Not covered

See `NOT_REACHABLE` in `surfaces.ts` (also printed by every run): e-mails (a stack without the email emulator has no mail server; with it only the verification and sign-in-code mails are read), desktop
only screens, voice, real integrations, passkeys and social sign-in, the mobile app. Tool calls,
admin pages with real data and billing's screens are now covered by the scenarios above.

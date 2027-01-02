# Dozo

Dozo runs persistent AI bots, each with its own computer. Run it on your own server for free, use
the hosted version at [app.dozo.bot](https://app.dozo.bot) (a free plan and paid plans; sign-up is
open), or install the desktop app for macOS, Windows or Linux and keep the server and your chats
and files on your own computer (what is sent to a model goes to the provider you chose). This repository is its
source code: source available, with Dozo's own files under the Elastic License 2.0 and the code it
builds on under Apache-2.0. Dozo is an independent fork of
[Rakazo](https://github.com/elie222/rakazo) and is not affiliated with or endorsed by the
Rakazo project.

## Principle

The committed tree is upstream plus new files. We do not edit upstream files. The two exceptions are a
fork notice at the top of the root `README.md`, delimited by `dozo:fork-notice` comments, and three
issue forms under `.github/ISSUE_TEMPLATE/` (`dozo/AGENTS.md`, Invariants).

The repository page on GitHub shows `.github/README.md`, a new file, in place of the root `README.md`,
which stays upstream's below the notice.

Why: upstream lands about 2,500 commits a month and we merge it continuously. Every edited upstream
file is a permanent merge conflict. New files never conflict.

The rename from Rakazo to Dozo is not committed. A codemod is applied to a throwaway staged copy of the
source right before the Docker build, and a leak gate fails the build if upstream branding survives.
Branded output is never committed.

## Layout

| Path                                                | What it is                                                                                                                                                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dozo/brand/`                                       | The brand overlay: `brand.json` (rules, names, placeholders), `apply.mjs` (codemod), `check.mjs` (leak gate). See `dozo/brand/README.md`                                                                  |
| `dozo/docker/`                                      | Staging and image build, the compose ports override, the gates. See `dozo/docker/README.md`                                                                                                               |
| `dozo/e2e/`                                         | Browser suite against the running stack. See `dozo/e2e/README.md`                                                                                                                                         |
| `dozo/theme/`                                       | Theme tokens for the Dozo look and the compose override that loads them. See `dozo/theme/README.md`                                                                                                       |
| `dozo/design/`                                      | Design reference: the source of truth for how Dozo should look                                                                                                                                            |
| `dozo/deploy/`                                      | Running the server side on one host behind a Dokploy panel: deploy and roll back, the production compose layer, firewall rules for bot computers, backups and a health check. See `dozo/deploy/README.md` |
| `dozo/desktop/`                                     | The desktop app for macOS, Windows and Linux: a Rust (Tauri 2) window around the web app, built on the host. See `dozo/desktop/README.md`                                                                 |
| `dozo/mobile/`                                      | The iOS app: upstream's Expo app built as Dozo from the staged tree, simulator only so far. See `dozo/mobile/README.md`                                                                                   |
| `dozo/sync.sh`, `dozo/SYNC.md`, `dozo/sync-agent/`  | Merging upstream, and the agent the monthly sync calls when the gate fails. See `dozo/SYNC.md`                                                                                                            |
| `dozo/LICENSE`, `dozo/NOTICE`                       | The licence of the fork's own files, which files those are, and the notice of changes                                                                                                                     |
| `dozo/AGENTS.md`                                    | Rules for agents and contributors in this fork                                                                                                                                                            |
| `dozo/LAUNCH-CHECKLIST.md`                          | What the owner must decide or supply before going public                                                                                                                                                  |
| `dozo-*` files in `apps/`, `packages/` and `infra/` | Fork-only source (local models, the bot avatars, the shell stylesheet). They sit inside upstream packages so they resolve there; they are new files, so they do not conflict with upstream                |

## Build and run

Nothing is installed on the host (the exceptions: `dozo/AGENTS.md`). Node tooling runs in Docker.

- `make up` builds and starts the stack; `make olc` is the fast check (run after every change);
  `make qa` is the full gate (run before merging). Commands, variables, exit codes:
  `dozo/docker/README.md`.
- Gates exit with code 2 on failure.
- `make olc` needs an `upstream-main` branch (local, or origin's, whichever is fresher); the first-time commands are in `dozo/SYNC.md`.

## Syncing with upstream

Run `dozo/sync.sh` and follow `dozo/SYNC.md`. Branch `upstream-main` is pristine upstream and `main` is
ours.

## Identifiers

Technical identifiers keep their upstream names so that merges and tooling keep working; a few
persisted ones are renamed on purpose. The list of both is in `dozo/brand/README.md` (Identifiers).

The auth cookies are the exception, for security: over https every cookie the auth library writes
(session, OAuth state, passkey challenge, hosted sign-in nonce) is named `__Host-better-auth.<name>`
instead of `__Secure-better-auth.<name>`, so a page on a subdomain of the same site cannot plant one
with `Domain=<parent>`. The old names are never read, and a browser that sends one gets it expired
(only the auth cookies' own old names). That expiry cannot remove a copy a subdomain planted with
`Domain=`. The server ignores it because it reads only the `__Host-` name. A browser sign-in finished
in the phone app returns a one-time code bound to the app's verifier. The session never travels in
the app link. Older clients must update before a new browser sign-in (see [SYNC.md](SYNC.md)).
Plain http keeps the library's names. `packages/auth/src/dozo-host-cookies.ts`, held by its test.

## Hosted plans

Billing is off unless the server has the payment secrets (`docs/self-host-billing.md`), and a
server that does not bill behaves as upstream's does. A server that bills has three plans, laid
over upstream's own-model tiers by `packages/contracts/src/dozo-plans.ts`. It offers two of them,
Free and Premium, and sells none yet:

- **Free** (tier `standard`): permanent, no card, no trial. Bots run on the member's own model
  connection. No hosted computer: the server refuses to start one, and a computer on the member's
  own machine still works. A bot still answers. A run is not offered the tools that need the
  hosted computer and is told it has none, so it works with web lookups and connected apps and,
  when a task truly needs a computer, says the member can connect their own from the desktop app and
  never says to upgrade (`packages/adapters/src/dozo-no-computer.ts`). The same holds for a paid plan whose hours
  for the period are spent, and for an overdue payment, where the bot names the payment instead.
  It is decided once at the start of the run, with the allowance the computer's start checks, read
  alongside the run's other setup; if that read fails the run keeps its computer. A turn paused in
  computer mode, for a takeover or after using the computer keeps it; a message with files from a
  run without it is refused plainly. A server that does not bill never withholds the computer. A
  new organization starts here, and one whose subscription ends returns here.
- **Premium** (tier `pro`) and **Premium Plus** (tier `max`): upstream's Pro and Max terms, a
  monthly computer allowance and a computer size. They start without a trial.
- Premium keeps its monthly price ($49 a month), has no yearly price, and is coming soon: Billing shows Free's owner, where Subscribe
  would be, the plan's name and monthly price in muted text (read from the code) beside a disabled
  "Coming soon" button. Mobile Billing (not the store build, which never shows the screen) shows
  that owner one plain "Premium / Coming soon" row in place of "Choose a plan", which returns once a
  plan is on sale. No limit notice offers Upgrade to a plan that is not on sale (`paidPlanOnSale`
  in `packages/contracts/src/dozo-plan-limits.ts`): Free is told to turn on Let Bots Use This
  Computer in the desktop app. Premium Plus keeps its price but is not offered at all (only `pro` is in `DOZO_PLANS_OFFERED`);
  an admin can still grant it, with every term upstream derives from its price (a free period's
  speech allowance, for one). An offered plan is sold only once it is in `DOZO_PLANS_ON_SALE` in
  that file, the one switch. Until then
  the server refuses every request that would bill it, whatever a client sends: a checkout
  (also reached through choosing one's own key) and a tier change, a switch to yearly (Premium has
  no yearly plan to switch to at all) or a renewed trial of a subscription, each with `plan_coming_soon` ("This plan isn't on sale yet.", in every
  language the app has). The billing status marks such an offer `comingSoon`. A subscription that already
  exists keeps its plan, price and terms through every sync.
- Every plan opens its chats. The server's `access` is false only where a server sells seats without
  model credits. The phone's gate (`apps/mobile/lib/billing/dozo-app-access.tsx`) closes the chats on
  that answer alone, never while the account or billing read is pending, offline or failed; paid use
  is refused by the server. The phone store's product is upstream's first tier, which is Free here,
  so the server neither offers nor opens that purchase.

Upstream counts computer hours only on a metered cloud provider. Here every computer the server
hosts counts, the shipped Docker provider included, so the allowance holds on our own host.

Each plan has a shared space: the bytes of files an organization may keep across its Spaces, 500 MB
on Free, 2 GB on Premium and 5 GB on Premium Plus (`sharedSpaceBytes` in
`packages/contracts/src/dozo-plans.ts`). Files are what `artifacts` rows record: uploads, files
bots attach or generate, inbound attachments, kept screenshots and imported files, every version
counted. `packages/db/src/dozo-shared-space.ts` refuses the write that takes the organization over
(`shared_space_full`), inside the transaction that records the file and behind a lock per
organization, so writes running together cannot pass the limit between them. Nothing is deleted
and everything stays readable when a plan ends with more than Free allows; only new files are
refused until enough is deleted. Only Premium or Premium Plus in force raises the limit: a live
subscription to it, or a plan an admin granted that has not ended (the higher of the two counts);
every other organization, one that only buys credits included, has Free's. The billing status
carries the plan's name and the bytes in use (`sharedSpace`, read with the same count), which
Billing shows on web and mobile; a server that does not bill sends none. The test beside that
file lists upstream's writers of file rows and fails when a sync brings one it does not know. The
lock, the count across Spaces and row security are tested in `dozo-shared-space.postgres.test.ts`,
which needs a migrated database (`VERIFY_DATABASE=1` and `DATABASE_URL` of the runtime login); the
unit gate has none and skips it, so run it by hand after changing the check.

An admin can change two numbers per plan without a deploy, on the admin page's Plans section: its
shared space and, on Premium and Premium Plus, its monthly computer hours (at least one; Free never
gets hours). Prices stay in code: a new price is a new price at the payment provider. The values
live in `dozo_plan_quotas` (`packages/db/src/dozo-plan-quotas.ts`); an empty one follows the
terms in `dozo-plans.ts`. Every limit reads them from the database on each request, so a change
holds on every instance at once: the shared space, the computer allowance, the hours Billing shows
and the check that a move to a smaller plan fits this month's use. Each change is a
`deployment.settings.changed` security event. Lowering a quota deletes nothing, as above. The
landing page still shows the terms in code, so the admin page says in one line what it states
when a value differs.

An organization on Free spends nothing of the operator's. The operator's own model already needs
credits (upstream's guard, on every model call a run or a background job makes). On top of that,
`packages/adapters/src/dozo-plans.ts` withholds media generation and the operator's external
reviewer from a run unless the organization pays (a live subscription or a credit balance); with
no reviewer the run asks the person before a consequential action, as upstream does for any
reviewer it cannot reach. A monthly credit plan's computer share counts only while its
subscription is live: its amount stays on the billing account after cancellation, and with Free's
model access an ended plan would otherwise keep getting computer hours (`packages/db/src/billing/sandbox-allowance.ts`).

An admin can give a member's own organization Premium or Premium Plus for a while, from the admin
page (Set plan), without a subscription. The grant is a row in `dozo_plan_grants` (tier, end date,
who gave it, an optional note) that the subscription sync never writes, so a webhook cannot
overwrite it. `tierInForce` in `packages/db/src/dozo-plan-grant.ts` is the one place that compares
the end date and takes the higher of the paid tier and an unexpired grant's; the computer allowance
and size, the shared space, the operator's paid services and the billing status all read the plan
through it. A grant ends by that comparison alone: nothing runs when it ends, and the organization
is back on what it pays for, Free when nothing. A granted plan has no price and no billing row, so
the billing page shows no price for it. Billing (web and mobile) shows when the plan in force
renews or ends, a grant's end included, and the days left (`planEnd` in the status, picked in
`apps/api/src/dozo-plan-end.ts`); a plan that ends within seven days shows in the warning colour.
A grant above a subscription shows its end and the plan that follows, without the warning, and
the subscription keeps its own renewal line. An end already past is not sent.
Every change is an audit event in the organization's own audit log, as the operator: the event
names the admin only by id, never by email, and not the internal note (which stays on the grant
row). The event is the lasting record of who gave or ended
a plan, since a new grant overwrites the row's giver and ending one deletes the row; it is written
just after the change, as the audit primitive takes no transaction. Ending a plan that was not
there changes and records nothing. A grant ends at the end of a UTC day, and the page offers
tomorrow as the first. A grant only raises the computer allowance: it is at least the granted
tier's, whatever a trial or a monthly credit plan gives, and an organization with only a grant has
the monthly reset date. The table has no row security, as `billing_accounts` has none: the plan is
read inside a member's own requests and uploads.

Billing mails an organization's owners, the members who manage billing, in English or Turkish
(`packages/auth/src/dozo-billing-email.tsx`; no unsubscribe link, as they are not marketing): once
when a payment fails (again only after it was paid up in between), once when a subscription is set
to cancel (the day the plan lasts until), and three days before the plan in force ends without
renewing, a canceled subscription's or a granted plan's (the plan that follows). Only owners who
were owners when it happened, active and with a verified address of their own, are mailed.
The mails are never part of what they are about: `apps/api/src/dozo-billing-lifecycle.ts` runs
after every step of a sync and after an admin's plan change, reports its own failures, and is made
up for by the next sync, the backup jobs and an hourly sweep. It decides in one transaction that
locks the organization's row in `dozo_billing_notices` (what was already told) and reads the
subscription as stored then; an occasion counts as told only once a mail was recorded for an
owner, and the migration counted whatever was overdue or canceled at the time as told, so nothing
earlier is mailed. Each mail is a row in `dozo_billing_mails` with a backup job, sent after commit
without the caller waiting. A send claims its row and has a minute: sent, refused for good (never
tried again), or given back for the backup job; a claim left behind is taken over after five
minutes, so a mail the provider accepted just before a crash, a timeout or a failed mark can rarely
go twice. The reminder is one Graphile job per organization: it mails only if that is still the
end, then queues itself for the next one. The hourly sweep (a Graphile cron, once across all API
processes) queues a reminder that is missing, gives up on mails whose backup job ran out of tries,
and deletes settled mails after 90 days. The API runs these jobs
(`packages/adapters/src/dozo-job-queue.ts`) on a pool of two connections of its own; Graphile
checks once a minute for jobs that have come due, the one timed check besides the sweep. Without
account email nothing is sent. Receipts are the payment provider's own mails, turned on in its
settings, so none is written here. While a subscription is past due, web and mobile show the owner
one line with Manage billing.

A plan picked on the landing page follows the visitor to checkout. The landing page shows Free and
Premium (Coming soon); a sign-up link may carry `?plan=premium&period=month`, and the web sign-up
page keeps a valid pick for the tab and drops both parameters from the address (anything else,
Free and Premium Plus included, is ignored). When the app opens after setup,
`apps/web/src/pages/dozo-shell.tsx` opens Billing with that plan and period selected, once (while
Premium is coming soon, Billing shows it as coming soon): closing Billing forgets the pick and the
account stays on Free. The server still prices and refuses the tier and period itself, so a link
cannot open a price that is not offered. A plan checkout left unpaid returns to
`/app?billing=canceled`, which reopens Billing quietly.

Tier ids and price lookup keys are upstream's and never change. Prices change in that one file:
both paid plans keep upstream's amounts. Known limits:

- A paid plan is bought on the web, in Settings > Billing. The mobile app shows the plan and
  changes between paid plans, but upstream's mobile plan choice has no tiers, so it cannot start
  one: an Upgrade from Free on mobile opens the web app's Billing in the system browser. Store
  rules on buying a digital subscription outside the app have not been checked. While no plan is
  sold, an Upgrade from Free on the web opens Billing on Premium coming soon.
- What a refused limit says and offers (Free's missing computer, spent hours, a full shared space,
  busy computers, the computer and Space counts, a checkout of Free) is one table,
  `packages/contracts/src/dozo-plan-limits.ts`, in English and Turkish only (the fork's sentences
  have no catalog). Every failure shown through `errorText` gets its sentence; the upgrade action
  is wired in the composer, the computer screen and mobile's failed-send alert. Only a member who
  manages billing is offered it. The run error's Details, shown to admins only on the web, give a
  limit's code (`computer_not_in_plan`, ...) instead of the server's English sentence.
- When a subscription and a higher grant coexist, the billing status reports the granted tier, so
  the plan picker marks that tier as current while the subscription bills the lower one.
- While a server has a free plan, a computer's saved home is never deleted: neither 30 days after
  a paid plan ends nor after 90 days unused (upstream deletes it only when the organization can no
  longer run bots, and on Free every organization can).
- The referral program is off: its reward is a month of the cheapest plan, which is Free, so
  `apps/api/src/billing/referrals.ts` turns itself off and no reward is offered or paid.
- The shared space counts files only. A computer's saved home (no size is recorded; upstream caps
  one at 5 GiB), pages, memory and messages (database text) are not counted.
- An import that does not fit is refused whole, after its files were written and removed again.
- An image or video is not generated when the shared space has no room at all: the bot is told
  why and nothing is spent. One that starts with room left and still does not fit is reported as a
  failed generation, without the reason, and its cost is not returned.
- A mail's attachment that does not fit is left out; the mail itself arrives.
- Nobody may hold a paid subscription to tier `standard`: it would pay and get no computer. No
  such subscription exists, since the server has never billed, and Free cannot be checked out: a
  checkout that names no paid plan is refused as `plan_not_offered`.
- The shared space in use shows in Billing only, read when the screen opens. The files screen
  does not show it: it would need a second read of the billing status.
- Upstream's own billing tests (`*.test.ts` without the `dozo-` prefix) assert upstream's plans;
  they run on the pristine tree only.
- Three optional operator services have no plan check and stay off on a server with a free plan
  unless that cost is accepted: a keyed web search provider (`WEB_PROVIDER=keenable` with
  `KEENABLE_API_KEY`), the operator's managed app connectors (`COMPOSIO_API_KEY`,
  `PIPEDREAM_*`) and bot mail (`BOT_EMAIL_SMTP_URL`, limited per person per day). The default web
  search needs no key.
- Upstream's marketing pricing page (`apps/www`) is not built or branded and still describes
  upstream's plans.

## Model pool

A person's own connections to the same provider can stand in for each other. When the one a run is
on runs out of quota or credit, or its key is refused, before anything is shown, the call moves to
the next open connection of the pool, and the one that ran out rests until the provider's reset
(else an hour, at most a week). The next runs skip it until then and go back to it after. It is a
handover, not a way around rate limits: a short rate limit, an overload or an empty reply retries
as before and never moves to another connection of the pool, and a run stays on one connection.

- The rule is `packages/core/src/dozo-model-pool.ts`; the runtime side and the anchored rules it
  needs are in `packages/adapters/src/dozo-model-pool.ts`; which kinds of connection may join is
  `dozo-model-pool-capabilities.ts` (keys, own endpoints and subscription sign-ins).
- Subscription sign-ins: a pool of them is the person's own accounts, used under each provider's
  terms, which are theirs to keep. One that ran out rests for its account (a digest of the account
  id the provider gives), so a token refresh or signing in again with the same account keeps the
  rest and another account ends it; a provider that gives no account id rests the sign-in instead,
  like a key. Two connections signed in to the same account are one member. A sign-in that must be
  made again leaves the pool until it is, and a run whose chosen connection is one starts on the
  next. A usage window's reset is read from the provider's headers or its "try again in" words,
  else the default rest. No quota endpoint is called.
- The pool lives in fork tables with no model in `schema.prisma` (`dozo_model_pool_off`,
  `dozo_model_connection_cooldowns`, `packages/db/src/dozo-model-pool-store.ts`). A connection
  without a row runs exactly as upstream's does. `dozo_model_pool_members` is no longer read or
  written by the app and waits for a deferred migration to drop it. The store's SQL and row security
  are tested in `dozo-model-pool-store.postgres.test.ts`, which needs a migrated database (see
  Hosted plans).
- When every connection rests, the run tries the one that opens first and fails with the
  provider's own message. A pinned run keeps the connection it asked for. Moving to another
  connection mid-run rebuilds the provider's prompt cache, so that call costs more.
- Settings: where two or more of one provider's connections may join (the first five added), each
  of their pages in Models has one switch that pools all of them or none
  (`apps/web/src/pages/model-settings/dozo-model-pool.tsx`, procedures `dozoModelPool.get` and
  `dozoModelPool.set` in `apps/api/src/dozo-model-pool.ts`, the offer in
  `packages/adapters/src/dozo-model-pool-settings.ts`). The server refuses any other connection,
  records each change in the activity log (`model.pool.changed`) and sends the person's roster
  signal. A resting connection's row shows when it opens; a rest that starts while Models is open
  shows when it is opened again or the window gets focus. A connection added later joins when the
  switch is turned on again. Mobile has the same switch and time on a connection's page
  (`apps/mobile/components/dozo-model-pool-switch.tsx`), read again on each roster signal.

## Phone: themes and a bot's backup models

- Settings > General > Appearance on the phone is one native menu of System, Light, Dark and the
  six named themes, with Message color (Bot color or Neutral) under it, kept on the device as on the
  web (`apps/mobile/components/dozo-appearance-setting.tsx`; details in `dozo/theme/README.md`).
- A bot's settings, under its model, list the bot's own backup models in order, as the web does
  (`apps/mobile/components/dozo-bot-backups.tsx`, procedures `dozoBotModelBackups.get` and `set`):
  add one from the models of your own connections, change, move up or down, remove. They are read
  again on each roster signal.

## The landing page's dragon and seal in the app

The web app (and the desktop app, which hosts it) carries four touches of the landing page's red,
the brand's one red (`--dozo-brand-red` in `dozo-shell.css`, the logo band's). The dragon's visor is
its own night-blue band (`--dozo-dragon-band`) with cream eyes (`--dozo-dragon-eye`), the same in every
theme, so it stands apart from the bots:

- An approval card allowed once, always or for this run shows a small 承認 seal in place of the tick,
  and so does an instruction change that was applied, on purpose: it is an approval too
  (`apps/web/src/components/dozo-answered-mark.tsx`, two anchored rules in `AskCard.tsx`). It is
  pressed once when the person allows the card there, and still in the history. A refusal, a
  question, an expired card and the phone keep upstream's mark. The card's words are unchanged; the
  seal is hidden from assistive technology.
- The sign-in, sign-up and password screens show the dragon's head beside the logo
  (`apps/web/src/pages/dozo-auth-dragon.tsx`): it comes in once per page load, looks at the first
  field, then follows the pointer through the avatars' eye loop, and blinks.
- A chat with no messages yet shows the dragon asleep, faint behind the transcript
  (`apps/web/src/components/dozo-dragon-asleep.tsx`, four anchored rules in `transcript.tsx` and one in `Shell.tsx`). It
  is drawn only once the chat's snapshot has arrived with no messages (the shell tells the
  transcript, `dozoLoaded`), never while a chat is still loading, and fades in half a second after;
  the first time per page load it opens its eyes, looks about and sleeps again. Left untouched for
  7 seconds it wakes and drifts one slow 24-second round about the chat, looking down at the
  composer half way, then sleeps; the next round comes 25 to 40 seconds after. Text in the
  composer puts it away, and a hidden tab stops a round. The first message removes it. A new bot
  greets first, so in practice this is a bot's New chat, or the moment before the greeting.
- A cold start's boot shell (the page before the app paints: the session check, the first
  screen's code) shows the dragon's head in its middle after 0.4 s, looking from side to side,
  drawn inline in `index.html` (the boot shell rule), so no script or stylesheet of the first
  paint grows. The whole-page wait after that (upstream's `PageLoading`: a page's code arriving,
  the chat list loading) shows the same head, looking from side to side and blinking with the drawing's own
  animation, in place of the spinner; it still fades in after half a second, so a quick load shows
  nothing. A share link's page (`/s/<token>`) keeps the spinner. One anchored rule in
  `PageLoading.tsx`; `DozoLoadingMark` in `packages/ui-web/src/dozo-logo.tsx`.
- The sign-in, sign-up and forgot-password addresses open without the rest of the app
  (`apps/web/src/dozo-app.tsx`, which `main.tsx` mounts in place of `App`; the addresses are
  `lib/dozo-auth-paths.ts`). A signed-out visitor gets the auth page after the session answer;
  someone signed in, a session that cannot be read, a failing page or any other address starts the
  whole app (`dozo-full-app.tsx`, which carries the avatar activity store), a chunk of its own that
  `public/dozo-boot.js` preloads on every other page. The update watcher
  (`lib/dozo-client-update.ts`) starts when the browser is idle, and on an auth page at the first
  touch or key; recording a visit's origin (`lib/dozo-signup-attribution.ts`) loads the public
  suffix list only for a visit that names a campaign or comes from another site; and the build
  drops the chat UI package's unused modules from a chunk (the markdown parser, about 200 kB, is
  no longer in the first load). The web startup budget measures the entry the page lists, so it
  does not count the app chunk. `make hiz` measures the sign-in page.

The drawings are the landing page's files, copied to `dozo/brand/assets/web/` and mapped to
`apps/web/public/` (held equal to `dozo/landing/` by `brand.config.test.mjs`). The band and the
eyes are drawn over them, as the image cannot know the page's colours; the
contrast test is in `dozo-auth-dragon.test.tsx` (eyes on the band 12.9:1). Everything here loads with the sign-in page or
lazily (`apps/web/src/lib/dozo-lazy-surfaces.tsx`), not before the first paint; the colour names
and the whole-page wait's small head are in the first paint. Under reduced motion nothing moves: the head stands, the eyes look
ahead, the seal is already pressed and the sleeper keeps its eyes shut.

## Editing and regenerating

In a person's own chat with a bot, the More menu offers Edit on their last message and Regenerate
on the bot's last reply (`apps/api/src/dozo-message-revision.ts`). The server names the one message
each applies to; the menu reads that while it is open. Only the newest turn can change, and only when
going back undoes nothing outside the chat:

- the message is the caller's own, sent from the app: not from a chat app (that app already holds
  the reply and cannot unsend it), not a spoken call, not a group;
- the runs it started have ended (earlier ones are those an edit or regenerate replaced; the newest
  wrote the reply), and none called a tool or recorded an external effect (the same test upstream
  uses before retrying a routine run). A bot that searched, wrote memory, sent mail or used its
  computer gets neither option, since those cannot be taken back;
- nothing else was said after the reply, and no run in the chat is working or waiting.

The old reply is deleted with its events, so its words stay nowhere in the chat or in what the
model reads next; the next reply takes its seq, so the history keeps no gap. An edit replaces the
message's text. The old run row stays for usage. A server-side memory provider that already learned
the finished turn keeps it: providers forget per chat, not per turn, so only clearing the chat
removes it. Old clients drop the removed reply on their next read instead of at once.

Mobile offers the same two in a message's long-press menu (`apps/mobile/lib/dozo-message-actions.ts`);
Edit opens its own screen. The iOS menu is built before it opens, so the open chat reads what may
change again whenever its newest message or a run changes (`apps/mobile/lib/dozo-thread-menus.ts`).

## Pinned messages

Pins are upstream's: a pin is the chat's, seen by everyone who can open it, at most 20 per chat
(`apps/api/src/threads/thread-pins.ts`, column `messages."pinnedAt"`). The fork no longer has pins
of its own. Its earlier personal pins (table `dozo_message_pins`) in a chat one person reads (a
member's own chat with a private bot, or any chat of a Space with one member) were copied into
upstream's by `20270202120000_dozo_message_pins_to_upstream`: each message keeps the earliest time
it was pinned, a chat keeps its newest 20 counting the pins it already had, and who pinned is lost
(upstream does not record it). Pins in chats others share are not copied, so no member sees what
another pinned for themselves. The deferred `20270202120100_dozo_message_pins_drop` copies, by the
same rule, the pins the previous release made during the deploy, then drops the table with the
shared chats' pins.

A bot's extra chat pins its own messages on web, desktop and mobile: web's pin requests name the
open chat (one rule on `apps/web/src/pages/Shell.tsx`), mobile's through the rules on
`apps/mobile/components/thread/thread-pins.ts`. An Edit or Regenerate that removes a pinned message
takes its pin with it, as clearing a chat does, and signals the chat's pins to be read again.

## Task replays

A bot's owner can publish one finished reply of their own chat with it as a replay link
(`apps/api/src/dozo-replays.ts`, table `dozo_replays`, share link kind `replay`; web from a reply's
More menu, mobile from its long-press menu). Only the bot's owner, only for a reply to a run they
started in their own chat with it (main or extra): never a group, a chat app's conversation or
another member's bot. The review shows every step as a line (the step's label and, for a page the
bot opened, its public host only: no address literal, single-label or private name; a tool that is
not built in shows as "Action") and the screenshot the reply kept; the owner leaves out any of them
before the link is made. Screenshots start left out when any step of the reply typed text, touched a
saved login, a card or pay token, a sign-in or checkout address (query and fragment included) or a
site the bot's browser is signed in to, or could not be read; while the signed-in sites cannot be
read (computer stopped), every browser step counts. The table keeps positions and a SHA-256 of what
the owner reviewed, never text; the lines are read from the reply on every open, and a reply
rewritten since, deleted, or a bot gone or no longer the owner's closes the link. Links last 7 days
and are revoked in the same review. The signed-out page shows the logo, the frame, the line and
previous and next.

A reply in the owner's own chat with their own bot keeps up to 24 of the screenshots its calls
already took for the model, at an even spread with the first and the last
(`packages/adapters/src/runs/turn/dozo-step-frames.ts`, three import redirects in the run loop; the
budget in `packages/db/src/dozo-step-frames.ts`). The extra ones (all but the last, which was kept
before) are written one at a time beside the run as pending rows of the same hidden step screenshot
type, never listed or served to a client, and kept when the reply finishes linking them. They count
against the shared space, never take its last 10%, and have a budget of 50 MB per bot: past it the
oldest replies' extra frames go first, never a reply with a live replay link. A reply whose last
screenshot could not be kept keeps none of the others, as before. A run that ends any other way
leaves pending frames that the bot's next frame write removes. There is no setting for this. A
screenshot can still show private data; the owner's review is the control.

## A bot's extra chats

A bot can hold extra chats beside its main one (`apps/api/src/dozo-bot-chats.ts`, table
`dozo_bot_chats`; web, desktop and mobile). They are the Space's, like the bot's main chat:
every member who can open the bot sees and uses them; who made one, or may edit the bot, renames
and archives it (`canChange`, which the menus follow). A bot holds at most 20 open extra chats and
100 in all; an archived one is read only (nothing new is sent to it) and leaves search, as an
archived bot does. The bot's memory and computer are one across its chats. Chat apps use the main
chat only. The phone's badge and the inbox rows count main chats only, as web's Dock badge and bot
rows do; an extra chat has its own unread dot.

On the phone a bot's extra chats are on its profile (reached from the chat's title), under Chats,
only when it has some: a tap opens one on its own route, a long press opens its sheet (rename, mark
as read or unread, snooze, export, archive). New chat is in the profile's "..." menu, and
names the chat by when it began, as on web.

The inbox lists them as web's roster does: each open, awake extra chat is its own row under its
bot's row (`apps/mobile/lib/dozo-inbox-chats.ts`, `components/dozo-inbox-chat-row.tsx`), in line
with the bot's name, with its name and its own unread dot, never the bot's. The rows come from one
read of the selected Space's chats (`dozoChats/list` without a bot), not one per bot, and are read
again on each roster signal, never on a timer; a bot with none, a server without the read, and the
share picker look as before. The badge and the bot's row count the main chat only, so reading or
marking an extra chat (a tap, or its sheet: a long press, or the row's action) changes that chat
alone. A snoozed chat leaves the list until it wakes. Known limits: only the selected Space's bots
have chat rows (the roster stream is that Space's; another Space's bot shows them once it is
selected), a bot pinned as a tile on Android shows none (its tile is not a row; its chats are on
its profile).

The chat's title has a menu beside it (`components/dozo-chat-switcher.tsx`) in a one-to-one chat of
a bot that is not archived: the bot's main chat and each open extra chat (the open one marked),
then New chat, as web's header menu. A switch replaces the chat on screen, so going back and forth
never stacks routes; New chat opens the chat it makes, as on the profile. A route from a
notification marks the extra chat its thread names. The chat's "…" menu offers the profile's
actions (`components/dozo-bot-profile-menu.tsx`) but Duplicate; in an extra chat, its Export and
upstream's Pinned messages are that chat's, and Clear conversation (the bot's main chat only) is left out.

A chat route holds one chat (`DozoChatScope`, from its
`chatId`, or from the `threadId` of a notification: the main chat opens at once, with no request,
when that is the bot's main thread as the inbox or the saved copy knows it; any other thread waits
for the bot's chat list, and one it cannot place (an unreadable list, or an archived chat while the
main thread is known) shows the bot's profile, never the main chat); its main chat and an extra chat of the same bot can be stacked and share nothing: draft,
unsent sends, read visit, saved copy, pages, live stream and notifications are each the chat's own,
and every request about the chat on screen is built by `dozoChatTarget` in
`apps/mobile/lib/dozo-chat-target.ts`. In an extra chat there are no calls, no attachments and no
waiting line (the contract names a bot or a group only); `dozo-chat-callsites.test.ts` counts every
place the app asks about a chat.

The bot API, CLI and MCP reach an open extra chat by its id (`?chat=`, `--chat`, `chat_id`), through
one rule in `apps/api/src/dozo-api-chats.ts`; without one, every call is the main chat as before. A
chat the token cannot reach (another bot's or Space's, archived, missing, the main chat's own id) is
one 404, never the main chat. A token cannot make, rename or archive chats: its scope is "talk to
my bots", which says nothing about changing them. A chat app's conversation lands in the bot's main
chat (`dozo-bot-api-chats.postgres.test.ts` pins it); mapping a conversation to an extra chat is a
product decision not made yet.

A routine or one-time wait posts in the chat it was made in, or the one picked in its editor (web,
shown only once the bot has an extra chat): upstream's `routines.threadId`, read by
`packages/adapters/src/dozo-routine-chat.ts` for schedules, waits, change triggers, retries and Run
now, so quiet hours, the 12-hour catch-up, the daily send limit and queued ticks meet the same chat.
No chat (every routine made in the app before) is the main chat. While its chat is archived a
routine (the daily digest too) runs in the main chat and says so there once per archiving, in its
owner's language; brought back, it posts there again. A routine named in a message runs in the chat
the message was written in, and keeps its own chat.
Webhook, GitHub, email and chat-app triggers still deliver in the main chat, as upstream delivers
them, and the phone's editor neither shows nor changes the chat (an edit there keeps it).

Requests name an extra chat as `chatBotId` with `chatId`, never as `botId`. Deploy the API before
(or with) the web app: an API from before extra chats answers such a request with 400 (its own
"one of botId or groupId" check) and the app shows that error, instead of dropping `chatId` and
writing to the main chat. Clearing works in the main chat only; it clears the helper threads the
main chat started, not those of an extra chat.

## Discord

Discord is one more chat app beside Telegram and Slack, off until the operator saves a bot token as
a deployment messaging connection:

```sh
echo '{"botToken":"<token from the Discord developer portal>"}' \
  | node apps/api/dist/cli/admin.js messaging set discord
```

`messaging pause|enable|remove discord` work as for Linq. The token is stored encrypted in
`integration_provider_configs`; no environment variable reads it.

- Code: `packages/adapters/src/providers/messaging/discord/` (`dozo-discord-gateway.ts`,
  `dozo-discord-adapter.ts`, `dozo-discord-messaging.ts`), registered by the wrapper
  `packages/adapters/src/messaging/dozo-deployment-messaging-codecs.ts`; the name "Discord" is an
  anchored rule in `packages/core/src/messaging/messaging-providers.ts`.
- No dependency: Node's own WebSocket holds one Gateway session in the API process (the one that
  owns the inbound sink); the worker only sends over REST. The adapter module loads on first use.
- A person links a DM by sending the link code from Settings → Messaging to the bot's `@username`.
  In a server channel the bot hears only messages that mention it (it asks for no privileged
  intent), and the channel becomes a group chat as on Telegram.
- Replies never ping: every send carries `allowed_mentions: { parse: [] }`.
- Known limits: approval cards arrive as text with their link, not Discord buttons; no slash
  commands; several API instances would each open a session and see every message twice (the
  inbound handle dedupes it, but one API process is the supported shape).

## Organization logo

An organization's owner uploads its logo under Settings, Organization
(`apps/api/src/dozo-organization-logo.ts`, the auth library's own `organization.logo` column, so no
migration). The role is checked on the server before the picture is decoded. The bytes must be the
PNG, JPEG, WebP or GIF the upload names; an SVG is never taken, since it can carry a script. What is
stored is a 128 px square WebP the server drew itself: cropped to the middle, the first frame of a
GIF, transparency laid on white so dark ink shows in the dark theme. Only such a value is ever
handed to an app.

The logo shows in one place: the start of the sidebar header (web and desktop), and Account's
Organization row on mobile, for the organization the open Space belongs to. A guest of a shared Space sees the host's
logo there and their own in their own Spaces; someone who leaves the Space stops getting it at once.
A change sends the roster signal of every Space of the organization. No colour is taken from the
logo: the app stays monochrome. Mobile shows the logo only; it is uploaded on the web or desktop app.

## Organization skill library

An organization's owner puts a skill they wrote in its library with the Organization switch in the
skill's editor (web and desktop; shown once the organization has someone to share with). Every
member of the organization's Spaces then finds it in their skills, marked Organization and read
only, and their bots use it: the catalog, `/` and `skill_read` reach it
(`packages/db/src/dozo-organization-skills.ts`, tables `dozo_organization_skills` and
`dozo_organization_skill_hides`, `apps/api/src/dozo-organization-library.ts`). It is the one
skill system widened: the skill stays its owner's `agent_skills` row, only the owner changes or
deletes it, and writes keep the owner-only lookup.

One read decides what a member gets, on every read and in a row-level policy, never by clean-up:
they are a member of the open Space; the person who shared the skill still owns the organization
(`dozo_is_owner_role`, the SQL twin of `isOwnerRole`, tested against it) and still owns the skill.
A sharer demoted, removed or deleted takes the skill out of every member's reach at once. A member's
own skill and a built-in skill of the same name win over a library skill; a skill named like a
built-in cannot be shared. Names compare by `skillNameKey` (`packages/core/src/dozo-skill-name.ts`),
the key the resolver `findSkillByName` uses too, so padding a name gets around neither. The account
import keeps names as given (upstream's behaviour), which is why that matters. A member turns a library skill off for their own bots with the same
switch (listed under their skills while off, to turn back on). A change to the library, or the
owner changing or deleting a skill in it, signals every Space of the organization.

Trust: a library skill is the owner's text inside a member's bot, which runs with the member's
own secrets, connections, memory and approval rules; the owner can change the text later. Only the
text and its files are shared; nothing is written to or run on a computer by sharing. A run started
from a chat app by someone who is not the bot's owner gets built-in skills only, as before. Mobile
marks library skills in the list and opens them read only; turning one off is on the web or desktop.

## Feedback

The account menu's Send feedback opens a short note with an optional Include diagnostics switch
(`apps/api/src/dozo-feedback.ts`, `apps/web/src/components/dozo-feedback*.tsx`). It goes to the
address in `DOZO_FEEDBACK_EMAIL`; without one the item is not shown. With an email provider the
server mails it there, as plain text with the sender's own address to reply to. Without one the
dialog saves the report as a text file and shows the address to send it to.

Diagnostics are the surface (web or desktop), the browser's user agent, language and time zone,
the server's revision, and the ids and times of the sender's own failed runs in the last 7 days
(never their error text). The dialog shows the exact lines added under the note before anything is
sent, and the server sends only the runs it showed. Nothing is sent without the person pressing
Send. Limits: 5 reports per person and 60 in all per hour, per API instance.

Screenshots: a report can carry up to 3 pictures (PNG, JPEG or WebP, 3 MB each and 8 MB together;
a file picker, a paste into the note or a drop on the dialog on the web and desktop, the photo
library on mobile). The server accepts a picture only when its own bytes are one of those kinds
(never a GIF or SVG), refuses more than 40 million pixels, and draws it again in the same format,
turned upright, scaled to at most 2560 px on a side and with all metadata (location, device, time)
left out. The pictures leave the server only as attachments of the mail to the operator (the SMTP
and HTTP mail adapters carry `attachments`): they are not stored, not given a link and not logged,
and a refused picture counts against the same hourly limits. The body limit of the API's RPC
(16 MiB) carries three pictures as base64; the proxy has no lower limit. With no mail provider the
web dialog downloads the pictures next to `feedback.txt` as chosen, nothing is uploaded, and mobile
offers none (the share sheet carries text only). Larger screenshots are not scaled down in the
browser: they are refused with the same short message.

Not yet: the mobile app has no entry, and the local server shows none until the desktop app passes
it an address. There is no anonymous path to the hosted service from a local server.

## Bot API

Scripts talk to a member's own bots under `/api/v1/dozo` (`apps/api/src/dozo-bot-api*.ts`,
OpenAPI in `dozo/api/openapi.yaml`): list bots, send a message and follow the reply as
server-sent events, read the chat, export it. Each call carries a personal access token made under
Settings > General > Security > Access tokens (`apps/web/src/components/dozo-access-tokens.tsx`).

A token belongs to one member in one Space and reaches only the bots that member made there, or
the one bot it is limited to, as the MCP endpoint does (`apps/api/src/dozo-token-bots.ts`, one rule
for both). Another member's bot in a shared Space is left out of the list and answered as missing,
the same 404 as a bot that does not exist, though the app lets the member talk to it; a token is
not made for one. Only its SHA-256 and last
four characters are stored (`dozo_access_tokens`); it is shown once. Making one asks the person to
confirm it is them (as revealing a secret does) and mails the account's address when a mail
provider is set. It lasts 90 days unless made to never expire, and every token stops when the
account's password changes or is reset, or its owner or an operator signs out everywhere. It goes with its bot and with the member's place in the
Space, and stops for a deactivated or banned account. Revoking ends open streams within 10 seconds;
runs already started go on. Making and revoking one is in the activity log; the list shows when
each was last used.

It is read from the `Authorization` header only, never a cookie or the address, so another site
cannot call the API with a signed-in browser. It reaches the app's own send, transcript and export
procedures as its member (`createRouterClient`), so access checks, approvals and model limits are
the app's. Settings, billing, members and tokens are out of its reach: the app's RPC never accepts a
token. A stop word is refused (in the app it stops every run in the chat): stop a run in the app.
A message sent with a token never answers or ends a question the bot is waiting on.

Reads are open: a run started with a token reads, without asking, whatever its bot can read
(chats, files, memory, mail, connected apps) and the reply can carry it back. A token limited to one
bot reaches everything that bot can read.

Token gate (`packages/adapters/src/dozo-token-run.ts`, `dozo-token-marks.ts`, shared with MCP). Text
sent with a token may come from another program or agent, so it is not the owner's word. It is saved
with an `api:` client nonce (`packages/core/src/dozo-token-source.ts`) and shows a small key above
it on web and mobile. A bot is marked while its chat holds such a message (clearing the chat ends
it), while a bot it was spawned from is marked, or while it holds a mark: one is written when text
from a marked bot's run is delivered to it (a message, a delegated run's automatic answer, a group
handoff) or a marked run wrote its instructions or a ticket it now owns, until its chat is cleared
after that. A bot a marked run spawned, and the bot of a routine a marked run made or changed, stay
marked until that bot or routine is deleted. Background helpers and routines of a marked bot are
its runs; conversation memory keeps no turn of a marked run, and a message sent with a token never
answers or ends a question the bot is waiting on.

In a run of a marked bot every call that is not a plain read asks the person, even in Never ask or
Auto review: sends, connector writes, the cloud computer, the browser, files, memory, settings,
routines, other bots and the user's own computer; in Never ask, a skill or routine write is refused
instead (After outside content). The gate only asks: marks are written where the
approved call delivers or changes something, so a call the person denies leaves none, and a call
naming another bot by anything but a string is refused. Its cards say why (and, for work that
outlives the run, that the mark does too) and have no Always allow; the run starts as having read
outside content, and a marked routine's words and the sites a token's message names are not
trusted. An approved call goes ahead once without asking again, also when replayed after a restart;
the API call does not wait: its stream ends with `waiting_input`. A background helper of a marked
bot cannot ask, so it refuses such calls.

The owner ends a mark from the bot's menu (web, and on mobile the bot's profile and its chat's "…"
menu): Trust this bot again, after confirming it
is them (logged as an approval change; no token reaches it). Messages and marks from before then no
longer make the bot ask, though its history still counts as outside content. Not marked: a bot that
later reads a ticket a marked run commented on or that has no owner.

Limits: 60 requests and 10 messages a minute per token and 20 messages a minute per account,
counted in Postgres for every API instance (`dozo_api_minutes`); 120 requests a minute per address
(an IPv6 caller by its /64; a request whose address the server cannot tell is refused) before any
token is looked up and 3 open streams per token, per instance. A stream holds at most 1 MB for a
reader that stopped reading, then ends with `running`. A stream ends after 10 minutes with
`running`. Not yet: the mobile app has no token screen (a token is for a computer's scripts; make
one on web or desktop), the notice mail is in English, and there is no group chat or attachment
support.

## Agent mode (unverified)

On the local server only (the desktop app runs it and passes `HOST_USER_HOME` and `HOST_USER_PATH`),
a provider's own agent CLI can run a bot's whole turn as the person: Codex, through its own
app-server (`packages/adapters/src/cli-models/dozo-agent.ts` and `codex/dozo-codex-agent.ts`). It
was written against Codex 0.171's protocol schema and the ACP agents against their documented
protocol, and none has been run end to end against a real, signed-in CLI yet, so treat all of it as
unverified. Nothing is edited by hand any more:

- **Where it shows:** Settings > Models lists Codex, Antigravity and Grok, marked Agent, on every
  local server except Windows, where no row shows (process groups and the bridge's socket are Unix
  only). With the CLI on the person's login `PATH` (absolute entries only) the row offers Connect.
  Without it the row has one link, Download, to the maker's own page, a fixed https address in the
  agent's descriptor (`downloadUrl`). Dozo never downloads or installs a CLI. On the hosted service
  these rows come from the person's own computers instead (below).
- **Turn it on:** connecting is what turns an agent's mode on. After the person agrees (below) and
  the agent passes its check, the connection is saved and a row in `dozo_agent_modes` names the
  agent and that connection (no row is off). It is a setting of the server, written only by its one
  person's signed-in session (an access token never reaches this call), that holds an agent id and a
  connection and nothing else: never a path or a command line (the person's own agents, below, name
  theirs in a table of their own). If saving the connection goes through
  and writing the row does not, the agent shows as not connected, and connecting again takes the
  saved connection over. Nothing restarts: the agents are always in the catalog, and a run reads
  the setting.
- **Turn it off:** remove the agent's connection in Settings; its row goes with it (the table's
  foreign key), and the row in Settings offers Connect again. A line in the file `dozo-agent-tools`
  in the data folder (one id per line) from before the setting keeps an agent on until the line is
  removed from the file.
- **Connecting:** Connecting an agent asks the person to
  agree to what agent mode means and checks, there and then, that Codex is 0.171.x, is signed in,
  and reaches Dozo's tools through the bridge; a failed check says why and saves nothing.
- **A turn:** one Codex process per run, in an empty folder of the bot's own under
  `data/agent-work/`, sandboxed to that folder, asking only the person (never Codex's own reviewer).
  Codex's requests to run a command, change files or get more access become an approval card with
  "Allow once" and "Decline"; Dozo never answers for the session. Dozo's own tools reach Codex
  through a stdio MCP bridge that runs them in the run's tool executor, so approvals, daily sends
  and the token gate apply; its socket and key last only as long as the run.
- **Interrupted, never re-run:** a run waiting for the person keeps its Codex process in the server
  process that started it, for 30 minutes at most. If another process (or the same one after a
  restart) picks the run up, it ends with "The agent was interrupted" instead of starting Codex
  again; a mark in `data/agent-runs/` holds this across processes.
- **ACP agents:** Antigravity (`antigravity-agent`, run as `agy acp`) and Grok (`grok-agent`, run
  as `grok agent stdio`) are driven over the Agent Client Protocol
  (`packages/adapters/src/cli-models/acp/`), listed and turned on the same way. Dozo offers
  them no file or terminal methods: they use their own tools and ask through ACP permission
  requests, answered only with the one-time allow or reject option (never an "always" one), and
  every waiting request is answered as cancelled when a turn stops. The connection check reads the
  agent's version from `initialize` (Antigravity 1.5.x; no Grok version has been checked yet, so
  Grok cannot be connected), its sign-in from `session/new`, and waits for it to list Dozo's tools.
  Antigravity also asks the person to accept, separately, that Google's terms count this use as a
  reason to close their account. ACP reports no usage limits: an agent's own error is shown as is.
- **Your own ACP agents:** on the same servers the person can add up to 8 ACP agents of their own
  (`acp/dozo-custom-agents.ts`, table `dozo_custom_agents`): a name, a program (a name on their login
  `PATH` or a full path to an executable file), its arguments and the names of up to 16 variables
  it gets from their login shell. Unlike the mode table this names a program, and only there: the
  server that runs on their own computer and serves only them, which starts it as them. The server
  checks it when it is saved and again at each start (no shell, no relative path, no control
  characters, no `PATH`, `HOME`, `USER`, `LOGNAME` or `SHELL`), reads the variables' values from a
  login shell at each start and never stores them. Connecting asks for the same agreement and check
  as a built-in agent, except that no agent version is checked, only ACP version 1. Changing the
  program, its arguments or its variables, or removing it, removes its connection. Never on the
  hosted service: the device connection never lets a server name a program for a computer to
  start.
- **Not in agent mode:** runs that text sent with an access token reached (until the bot is trusted
  again), and every run the person did not start with their own message in Dozo.
- **Not yet:** more accounts or the model pool for agents, a way to turn an agent's mode off in the
  settings screen apart from removing the connection, and mobile: a phone
  connected to a local server shows no agent rows, because the phone has no screen for the tools on
  the computer at all.

### On the hosted service: the person's own computer

The hosted server has no person's computer, so there the agent runs in the desktop app on the
person's own computer, over its device connection. The server only routes the turn
(`cli-models/dozo-device-agent.ts`; the desktop side is `dozo/desktop/src/device_agent.rs`). It is
off for now: the desktop app declares no agent until its catalog entry is marked verified, so no
computer offers one. On the server it is opened with the file `dozo-agent-tools` in its data folder
(one provider id per line, as for an agent on its own computer); without a line there it stays off.

- **Where it shows:** Settings lists, for each of the person's connected computers, the agents that
  computer declares (`agent:<id>`), as "Antigravity · Laptop". Connecting stores which computer
  (`dozo-cli-account:device:<id>`), never a secret: the agent's sign-in stays on that computer.
- **Who:** only the bot owner's own direct message, on that owner's own computer, with their own
  connection; never another member of a shared Space, a chat app, another bot, a schedule, a
  webhook or token text (the same check as commands on the person's computer).
- **What goes to the computer, and on to the agent's own provider:** the bot's instructions, its
  memory, scratchpad and ticket context as the run has them, the conversation history (other
  speakers' words included), the bot's tool definitions and the results of the tools the agent
  calls. Values the run knows to be secret are redacted from the history and the tool results
  first.
- **What the person decides on the computer:** every permission the agent asks for, every file
  write through the app, and every read outside the bot's folder, in the app's own window; the
  server cannot answer these. The bot's own tools still go through the server's executor and its
  approvals, and a run counts as one that read outside content before the turn is sent. A turn
  is cut, and the agent stopped, after 200 calls of the bot's tools (or `MAX_TOOL_CALLS_PER_TURN`),
  20,000 frames or 8 MB of text, each counted per attempt.
- **Offline:** before the turn starts, the turn falls back to a backup model only if the bot or
  person set a backup list; after it started, or on the attempt after a pause, it ends as
  interrupted.

## Commands on your own computer

Upstream asks once per Space before a bot first runs a command on the member's own computer (the
desktop app's "Let bots use this computer"), and after "Allow in this space" runs every later
command there unasked. The fork keeps that first card and then reads each command
(`packages/adapters/src/dozo-user-computer-gate.ts`, `packages/core/src/dozo-shell-command.ts`):

- A command that only reads (`ls`, `cat`, `grep`, `find` without `-exec` or `-delete`, and a few
  more in `READ_ONLY_PROGRAMS`) goes ahead.
- Any other command asks with Allow once, Always allow this command and Deny. Always allow saves
  the exact words for that bot, in that folder, on that computer (table `dozo_command_policies`);
  Settings > Approvals lists them under Commands, where each can be changed or removed.
- Never ask keeps upstream's behaviour: the first card alone. A block rule on the tool still
  refuses every command.
- A routine's run never reuses the Space's first card. In Never ask its commands run unasked. In
  Auto with an approval model set up, the model decides each command (`judge` in
  `packages/adapters/src/runs/tools/run-tools-user-computer.ts`), with no read-only shortcut; in
  Auto without one, and in Ask, it asks. Any other run in Auto asks like Ask.

### Command rules

Each rule is the member's, for one bot (in a group chat, the rules of the member whose run it is).
A bot another bot starts or messages runs under its own rules, which start empty, so a block for
one bot does not hold for another. A rule does one of three things
(`packages/core/src/dozo-command-rule-match.ts`):

- **Allow**: exactly these words, in this folder. It needs the command to read as one literal
  program (above), so chaining, substitution, redirection, a variable before the program, `sudo`
  or `bash -c` never pass by a rule.
- **Allow with arguments**: these words followed by more plain words, offered only for plain
  readers whose arguments only name what to read or print (`PREFIX_PROGRAMS`: `basename`, `cat`,
  `cmp`, `df`, `diff`, `dirname`, `du`, `echo`, `file`, `grep`, `head`, `ls`, `pwd`, `readlink`,
  `realpath`, `stat`, `tail`, `tree`, `wc`, `which`), by their plain name, and never for a rule
  whose folder is a secret place (`.ssh`, `.aws`, Library, an absolute path outside the system
  folders). Every other command is allowed exactly or not at all, and the settings do not offer
  the choice: test runners (`pytest evil.py` picks the code that runs), git (a repository the bot
  can edit can make `git status` or `git diff` run a program through its configuration or hooks),
  any Windows program, and everything unknown. An added word may not be an option or a setting
  (nothing starting with `-`, no `=`), and must pass the read-only gate's check for secret places
  (`readableWord`: no absolute path outside the system folders, no `..`, no hidden or private
  location, no drive, no `/S`).
- An exact rule runs the same words every time, but not always the same code: `npm test`, `make`
  or `git status` run what the project's files say today, and the bot may have edited those files.
- **Block**: refuses any command containing these words on either computer, in any folder and in
  every mode, Never ask included, before an allow rule and before the Space's first card. From the
  program (by name: a path, case, `.exe`, an escape), the rule's other words follow in order within
  that command, with anything between, compared as paths (`./x/../build/` is `build`; only slashes
  mean the root `/`; `../build` stays another folder), and its short options appear in any order or form (`rm -rf` refuses `rm -fr`,
  `rm -r --force`; `git push -f` refuses `--force`, `--force-with-lease` and `+main`). A variable or
  substitution after the program in the same command can stand for the rest (`git $(echo push)`),
  and an unquoted glob for a word it matches (`git pu*h`). It reads through quotes, invisible marks,
  full-width letters, `sudo`, `env` and `bash -c '…'`, and checks a routine's command watch both
  when it is made and at every check. A best effort, not a security boundary: it errs toward
  refusing (`echo git push` is refused) and does not follow a program name built from variables
  (`X=r; Y=m; $X$Y`), `eval`, encoded text (`base64 -d | sh`), `python -c`, aliases or scripts the
  bot writes first, and it does not know PowerShell's own names and abbreviations (`Remove-Item -r
  -fo build` is not `rm -rf build`; block the PowerShell form as its own rule).
- A rule saved on the member's own computer allows on it; an exact one also allows on the bot's
  computer, which holds less of theirs. A rule saved on the bot's computer never allows on the
  member's own. A prefix rule stays on the computer it was saved on.
- Settings > Approvals > Commands (web and mobile) changes a rule between the three or removes it;
  a member sees and changes only their own rules in the current Space.
- All command decisions use `dozo_command_policies`. Roll back only to a version that reads that
  table. Older builds can still see stale approvals until the deferred migration drops
  `dozo_command_rules`.
- The card for a command on the bot's computer reads "Run on the bot's computer?" ("Botun
  bilgisayarında çalıştırılsın mı?"). Like every approval card title, the server writes it in
  English and no surface translates it yet.

### Commands on the bot's computer

Upstream never asks before a command on the bot's own computer (`shell` is exempt from approval).
The fork gates it by default (`dozoHostedCommandHold` in `packages/adapters/src/dozo-command-gate.ts`),
on the hosted service and on a self-hosted server's bot computers alike. A command that only reads
runs, except where upstream already gates every command: in a webhook run Auto review judges it
and Ask asks, and a run a token's text reached asks. Any other command (one that writes, reaches the network, deletes, or cannot be read) that no
allow rule covers counts as an action that changes something, as upstream counts other tools:

| Run                                                                                                                                                                       | Auto review                                                 | Ask  | Never ask        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---- | ---------------- |
| The member's own chat, also after it read pages, files or command output, and the owner's own routine                                                                     | approval model; a card when it asks, fails or there is none | card | runs             |
| Another bot's message, a spawned bot, a ticket, or any other run the owner did not start                                                                                  | approval model, told the task is not the owner's words      | card | runs             |
| Started by outside text: a webhook or email, a team chat's channel, an outside message taken in while it ran, a routine a change trigger fired or someone else last wrote | card                                                        | card | runs (as before) |
| Reached by a token's text                                                                                                                                                 | card, reads too                                             | card | card (as before) |

- The approval model sees the command and its folder, is told to ask when a command sends a local
  file or an environment value over the network unasked, and is told when the run already took in
  outside content (pages, files, command output, messages) it never sees, or when the task is not
  the owner's words (`packages/adapters/src/dozo-outside-review.prompt.ts`). In Auto review every
  such command is one more review call, with its cost and wait. A model that passes
  a command does not stop the run, a routine included; one that asks leaves a card. With only
  backup approval models the backups judge it ("The approval model's backups"); with none set, or
  when none answers, the command asks.
- An exact allow rule runs the command in every row but the last; a prefix rule only until the run
  takes in outside content. An always-allow rule for the tool runs it, as upstream does for any
  tool. Block rules refuse in every mode.
- A card in a run nobody watches (a routine, a webhook, a chat app) waits like any other card: the
  member is notified, and the wait ends with the run's other human waits (`STUCK_WORK_EXPIRE_AFTER_MS`,
  a day by default). A background helper's run refuses instead of asking.
- Which runs outside text started follows the lasting-write rule's `runStartedFromOutside`, with one
  departure: that rule counts a routine with no writer on record (`dozo_routine_writers`) as from
  outside, while the command rule counts it as its owner's, so routines made before the record keep
  running as they do today; with a writer on record the two agree. A Space member's own chat is
  theirs, judged by their rules.
- "Ask before commands on bot computers" (Settings > Approvals, shown once the Space has such a
  computer; per account, table `dozo_command_settings`) now means: a card, never the approval
  model, outside Never ask. An account without the setting gets the default above.
- It covers `shell`, and input on the bot's screen and files the bot writes below. A script the
  bot wrote is held when the command that runs it is (a script is not a read); a command watch's
  later runs (asked about once, when the routine is made) are not read per command.

Input on the bot's screen (`screenInputCall` in `packages/adapters/src/dozo-command-gate.ts`):
`computer_act`'s `type`, `key` and `focus` actions, an action of a kind the server does not know,
and `launch_app` can run a command, typed into a terminal or started as a program. The server cannot
tell whether the window with the focus is a terminal (the window title is the screen's own text), so
it never asks. Such a call is held like a command, without command rules (it has no command to
match):

| Run                                                                                                                                                                   | Auto review                                                                                                           | Ask             | Never ask        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------- |
| The member's own chat before it took in outside content                                                                                                               | runs, as before                                                                                                       | runs, as before | runs             |
| One that took in outside content (the screen counts: a look at it, or any `computer_act` result), another bot's message, a spawned bot, a ticket, the owner's routine | approval model, shown the text and keys and told outside content came in; a card when it asks, fails or there is none | card            | runs             |
| Started by outside text (as above)                                                                                                                                    | card                                                                                                                  | card            | runs (as before) |
| Reached by a token's text                                                                                                                                             | card                                                                                                                  | card            | card (as before) |

- Clicks, drags, scrolls and waits stay free, as do `computer_observe` and the page browser tools;
  in a webhook run upstream gates every `computer_act` call as before. "Ask before commands on bot
  computers" makes the second row a card too. A block or always-allow rule for the tool applies as
  for any tool.
- The screen is outside content, so in practice a run takes in outside content with its first look:
  in Auto review each `computer_act` call that types or presses a key is then one review call, with
  its cost and wait (a call batches up to 24 actions, so one review covers them), and in Ask one card.
- Allow for this run (`packages/adapters/src/dozo-screen-run.ts`): in Ask, the card for such input
  (or a file write, below) in a run of the member's own message offers it after Allow once, when
  an approval model is set. It allows that call, and the rest of the run's input on the screen (and
  its file writes) then goes to the approval model as in Auto review: a card again when the model
  asks, fails or there is none. It is no rule: it is read from the run's own answered cards, so it
  ends with the run (the next message is a new run), and the run's member alone can give it (anyone
  else's answer is refused, as Always allow is). A subagent inside the run gets it too: its screen
  input is the same run's, for the same member. It is offered only when the gate itself counts a
  model that would judge the rest. It never covers commands, and is not offered in a run outside
  text started, a token's run, a routine, another bot's run or Auto review; Never ask and block
  rules are unchanged. The user's own computer (`user_computer_*`) is not affected: there each
  screen action keeps its own approval.
- Not covered: a paste through a right-click menu with the mouse alone (text copied with the mouse
  from a page into a terminal) is a click, and stays free. A double click, an on-screen keyboard and
  `open_path` stay free because on the bot's computer image none reaches a command: `open_path`
  opens a file, a script or `.desktop` file too, as a browser tab and hands only an http(s) address
  to the system opener, and the image has no file manager, desktop-file opener or on-screen
  keyboard (`infra/sandboxes/supervisor/src/dozo-screen-opens-nothing.test.ts` fails if it gains
  one).
- The bot's computer is Linux, so the shell is known there; the reading below stays the one built
  for an unknown shell, which only makes more commands ask.

A file the bot writes on its computer (`write_file`, `heldAsInput` in
`packages/adapters/src/dozo-command-gate.ts`) can run later with no check of its own: commands and
screen looks start a login shell that reads the profile, an allowed command (`npm test`) runs the
project's scripts, and a git hook, a git setting or a scheduled entry runs too. Which files a
program reads cannot be told from the path, so no list of paths would hold: every write is held
like input on the screen, by the same table. The approval model sees the whole file; a call too
long for it to see whole (over upstream's 8,000 characters of arguments) asks a person instead.

- A plain file the bot then runs (`sh notes.sh`) is still held at the command. Allow for this run
  covers writes as it covers screen input. `render_plot` writes a picture, not text a program
  runs, and a browser download lands in Downloads; both stay free.
- A card for input on the screen or a file write offers no Always allow: that rule would pass the
  tool for good in every run, outside content or not. A tool rule set in Settings still applies.
- Cost: reading a file or getting a command's output already counts as outside content, so in a
  typical coding task every write after the first read is held. In Auto review that is one
  approval-model call per write, with its cost and wait. In Ask it is a card, and after Allow for
  this run one approval-model call per write. A file too long to review is a card in both. The
  owner's clean run writes as before.

How a command is read, and what that does not cover:

- The server does not know which shell runs it (the computer's login shell, or PowerShell on
  Windows), so it reads only what is plain in zsh, bash, fish and PowerShell: one program and its
  words, each bare or wholly quoted. Other shells (tcsh, nushell) were not considered. Two
  commands, pipes, redirections, variables, globs, `~`, braces, subshells, backslashes, an
  assignment before the program, `//` anywhere in a word (a Windows network share), curly quotes,
  control characters and invisible format marks make it unreadable. An unreadable command always
  asks, and offers no Always allow.
- The read-only list names what may pass, never what must ask, so a script, an interpreter or a
  copy of a program under another name asks. A program is matched by its bare name; a path asks.
- What a program does is not checked. An alias or function in the member's login profile can
  make `ls` do anything; a command allowed by a rule (`npm test`) runs whatever its files say
  today; a program put earlier on `PATH` by a command the member allowed runs under the name of a
  read-only one. Reading does not ask, including files that hold secrets. A Mac can
  reach the network through `/net/<host>` paths, which a read-only command may list.
- A rule is the member's for that bot on any of their own computers, not one device, and stays
  when a computer is removed and paired again (the Space's first card does not). It matches the
  exact words and the folder as the bot wrote it; `~/app` and the same folder by its full path
  are two rules. The card offers Always allow only when it shows the whole command
  (nothing hidden as a secret, nothing cut off).
- Deny on any command makes the rest of that reply refuse commands on the computer, as upstream
  does for a denied tool; the next message starts afresh.

The mobile app lists them too, from a Commands row beside approval Rules that shows only while
there is one (`apps/mobile/app/(settings)/dozo-commands.tsx`). Not done yet: screen control on
the member's computer keeps upstream's approval per app. The fork's
desktop app answers every screen request with "Screen control is not available on this computer"
(`dozo/desktop/src/device_run.rs`) and a bot's browser tools never run on the member's computer
(a computer on the user's machine is not graphical), so no browser or screen action reaches it
yet; only upstream's Electron app, which the fork does not ship, drives apps there. Asking per
action belongs with adding screen control to the fork's app. The server offers a connected computer
the screen tools only when it declares screen control on connecting
(`packages/adapters/src/dozo-device-capabilities.ts`; the desktop app declares commands only), tells the bot it can only run commands there, and answers a
refused screen request with that fact (`packages/adapters/src/dozo-device-screen.ts`).

## Your phone: calendar, reminders, contacts and location

A bot may read the member's own phone: its calendar (`phone_calendar_read`), its reminders
(`phone_reminders_read`, iPhone only), one person in its contacts (`phone_contacts_search`) and
where it is, once (`phone_location`); and add a new calendar event (`phone_calendar_create`) or
reminder (`phone_reminder_create`, iPhone only)
(`packages/adapters/src/dozo-phone.ts`; the app's side is `apps/mobile/lib/dozo-phone-device.ts`).
The phone pairs as one of the member's devices and declares each kind only while its switch is on in
the Phone settings and the system allows it. Phones are not computers: they never get commands,
screen or browser, stay out of Computers and its limit, and an account has one phone.

- Only the member who started the run reaches their own phone, from a chat no one else can read: not
  a group, a channel or a helper's thread, and only in a Space where they are the only member.
- Each bot's first read of calendar or contacts asks, Never ask included, and so does its first
  read after that kind's switch was turned on again; turning every switch off unpairs the phone.
  Every location read asks, and its card says approximate or precise. Phone reads run one at a
  time, and once one is allowed the run counts as having read outside content, so every later
  phone read in that run asks too (a calendar range over 31 days takes two approvals, by choice).
  A card approves only its own call, and a run may search contacts at most three times. The record
  of when a switch was turned on started empty, so a phone paired before it asks once more for each
  kind, at that kind's first read after the deploy that added it.
- Calendar: at most 31 days and 50 events, with title, times, location and calendar name.
- Reminders: at most 50, with title, due date, done and list name; a due range of at most 31 days.
- Writes: every write asks, in every mode, and its card shows the whole item as it will be written
  (title, times, all-day dates, location, notes, how it repeats); an item the card could not show in
  full is refused before any card. A bot only creates: it never changes or deletes an event or a
  reminder and never adds invitees, and a repeating event must end. At most three writes a run, and
  a card asked after the run read outside content says so, as does a card that follows a write
  whose result was unsure. An event goes to the phone's default calendar, which the card does not
  name (the phone only knows it when it writes); a reminder goes to the list the card names, and a
  named list the phone does not have is refused rather than replaced by the default one. Adding to
  the calendar or adding reminders has its own switch and system permission, apart from reading; on
  Android the system grants reading the calendar together with writing it, while the app reads only
  when Calendar is on.
- Contacts: a name to look up (two letters or digits at least; no wildcards, no paging; one line,
  without control characters, on the card and the phone alike), at most 10 people, each with their
  name and up to three values of the one kind asked for (phone numbers or email addresses), nothing
  else of the card.
- Location: one new fix while the app is open (never a cached or last known position), never in the
  background and never watched. The server measures freshness by its own clock: a reading that
  arrives within the 20 seconds the phone has counts, whatever the phone's clock says. Approximate
  is rounded to about a kilometre at any latitude unless the bot asks for precise; a phone allowed
  only approximate location answers approximate.
- Links are removed from names, titles, locations and calendar names on the phone and again on the
  server by one shared rule; the rest of the text goes to the bot's model as written.
- What is kept: the approval record holds a count (or that the location was read, or that an item
  was created), not the content,
  and a turn that read the phone is not learned into memory. The card and the effect's request keep
  what was asked (the name looked up, the date range, the item to write). A phone tool's output is not kept in the
  chat's steps: later runs see only that the phone was read (messages saved before this change still
  hold it). The bot's reply stays in the chat like any message, with whatever it repeated: export
  and backups carry it, and a member added to the Space later can read it with the rest of its
  history. While a run waits on an approval card, its saved turn (encrypted when content encryption
  is on, the default outside development) holds the earlier phone output; it is deleted when the run
  ends, and a card left unanswered ends the run after 24 hours (`STUCK_WORK_EXPIRE_AFTER_MS`).
- What the model may do with it: a number, an address or coordinates it learned can go into tools
  that do not ask, such as a web search or a page fetch (for a location, that is the point). A send
  to an address learned this way goes through the usual send approvals; in Never ask that means only
  the daily send limit, as for any other outside content.
- Known limits: only while the app is open in front (a phone that does not answer fails after 20
  seconds); not over the relay (a phone paired to a computer by code), which carries no device
  connection; a store build without a kind's native module hides its switch.

## Daily sends

Each bot may make a number of sends a day for a member without asking them
(`packages/adapters/src/dozo-send-limit.ts`, `packages/db/src/dozo-send-limit.ts`); past it, each
send asks with a card that says why and offers Allow once and Deny only. Settings > Approvals sets
the number for the account (50 until changed, 1 to 1000), under the mode.

- A send is `send_email`, `message_agent`, or an app action upstream's gate counts as changing
  something (declared not read-only, or named like a change, the same test that makes it ask in
  Ask mode). A batch counts each such action, plus one for an entry that names none; a call whose
  sends do not fit in what is left asks, and none of them is counted. A form submit made with
  `browser_act` is a send too (next bullet). Paid service calls (`service_call`, `paid_request`)
  and the member's own cloud coding agents are not sends here.
- Form submits (`packages/adapters/src/dozo-page-submit.ts`), judged before the call runs, so the
  limit can ask first. The same rule on both surfaces: a press of a submit control (a button with no
  type or of type submit, an input of type submit or image, also one a `form` attribute names) in a
  form that is not a search counts one; a batch counts each. A search is a form read with GET that
  says so (`role=search`, or a `type=search` field in it); it and a `method=dialog` form send
  nothing. A GET form that does not say it is a search counts, which can count a filter box once.
  Navigation, reading, filling and a click on a link or a plain button do not count. A button that
  only runs a script (`type=button`, a link, `role=button`) is not a submit: a page that sends from
  one cannot be told from any other click, and counting every click would stop a bot after the
  number of its clicks. That is this count's limit, as is `computer_act`, which clicks on the screen
  and is not counted. A press the browser cannot look at counts as a submit, so a miss errs towards
  asking: on the bot's computer a control inside a frame or a page it cannot read (a ref the page
  no longer holds is skipped, as the click itself would fail); in the user's browser an element it
  cannot find or a page it cannot read.
  - The bot's computer: its page browser's purchase check, which already runs before each
    `browser_act` with a click, also says how many of the clicks submit (`submits`, in the answer
    only when some do). A computer image from before this does not say, so nothing counts there
    until its image is rebuilt.
  - The user's own browser: before a call that clicks or types a line break, the server asks the
    desktop about each element alone (`DOM.describeNode`: its tag and attributes), which settles
    every press that cannot submit (links, plain and script buttons, text areas). Only when a press
    could submit does it read the page's DOM (`DOM.getDocument`, depth 256) once, to find the
    form around the control. That DOM crosses to the server, so it can hold page text and
    attribute values; it is judged in memory and nothing of it is logged, stored, put in an event
    or the call's arguments (a test holds this). Frames and shadow trees the desktop does not
    return count as submits, and a page too large to read counts each press that could submit. A
    line break typed into a one-line field of such a form is a submit there; the bot's computer
    types no line breaks into one-line fields, so it has none to count.
  - A call approved on its card is not counted, as for any send, so the first action the user's
    browser asks about on a site (its card) is free and later ones count.
- Counted when the gate would let it go without a person: allowed by Never ask or an Always allow
  rule, or left to the approval model. A send a person approves on its card is not counted. One
  the approval model then asks about, or that fails, still counts, so the number errs towards
  asking sooner. A run resumed after a crash may count a call twice for the same reason.
- Per member, per bot, per day of the member's timezone (UTC until one is set), so each new bot
  has its own number. One conditional upsert per call (table `dozo_daily_sends`), so concurrent
  sends on any number of instances never count past the number. Rows older than yesterday go when that bot next sends. A bot that
  changes the member's timezone (`update_preferences`, offered in the member's own chats only)
  can move to a date that has not started elsewhere: the timezones in use span at most three
  dates at once, so that is at most three days' sends in one real day.
- It asks in every mode, Never ask included; a block rule still refuses. Where a card cannot wait,
  upstream's rules hold: a background helper refuses instead. Webhook and routine runs post the
  card as they do for any other gated action.
- The card's reason is English, like every card detail the server writes. Mode's description
  for Never ask ("Asks only before purchases and the first use of your computer") does not mention
  it. The mobile app has no setting for the number; it shows the card.
- `send_email` keeps upstream's own account-wide cap of recipients a day (`botEmailDailyLimit`,
  set by the operator), which refuses rather than asks.

## MCP endpoint

Outside MCP clients (code editors, other agents) reach a person's own bots over Streamable HTTP at
`/api/v1/dozo/mcp`, with one of the Bot API's personal access tokens in an
`Authorization: Bearer` header (`apps/api/src/dozo-mcp.ts`, `packages/adapters/src/dozo-mcp*.ts`).
Tools: `list_bots` and `send_message`, which waits up to 45 seconds for the reply and returns at
once when the bot asks a question or needs an approval (that is answered in the app); each bot's
chat is the resource `dozo-chat://<bot id>`, the newest 64,000 characters of the chat export. A
token reaches only the bots its owner made in its Space, or its one bot, by the Bot API's rule. The server keeps no
session (each request is authenticated on its own) and answers protocol versions up to 2025-11-25;
a newer client falls back to those. A token's requests and an account's messages count against the
Bot API's budgets (a token's share and the account's total of messages), shared by every instance; an address that presents 20 refused tokens in a minute
waits a minute (per instance); bodies up to 64 KiB. A bare stop word is refused: stop a run in the app.

A message sent over MCP carries the token mark, so the Bot API's token gate holds its run: it asks
in the app before any outside effect, whatever the approval mode, and nothing it names is taken as
the owner's own word.

On the server on your own computer, point a local client at
`http://127.0.0.1:<web port>/api/v1/dozo/mcp` with the same header; the web port is the address
the app window opens.

## Bot learning

A bot learns from its owner's own direct chat in a Space with no other member or guest, set per
bot under its Memory: Off (the default, no call, job or row), Ask first, or Auto. Code:
`packages/adapters/src/dozo-learning-*.ts`, prompt `dozo-learning-review.prompt.ts`.

- **When:** a review starts once ten of the owner's turns wait, or fifteen minutes after the last
  one if three wait; at most six a bot a day, one at a time per bot (`withLease`), one tool-less
  call on the owner's chat-summary model (the bot's own after it fails), recorded as setup usage.
- **What it reads:** the owner's own messages (pasted text over 2,000 characters left out), the
  bot's replies only from turns that read nothing beyond the turn, the notes, the names of the
  bot's skills, and what the owner turned down. Saved secrets are hidden as in a run. Turns that
  read the phone, came by a token, or that anyone but the owner started are never recorded.
- **Notes (Auto only):** facts, preferences and corrections about the owner, written to the bot's
  memory, each listed under Learned to undo; a line the owner undid or edited is not written again.
- **Skills (Ask first and Auto):** at most one suggestion a review, a draft taught skill posted
  with teaching's draft card in the bot's chat. Nothing is saved until the owner saves it.
  Deleting the draft (or the skill later) turns its name down for good. While one is unanswered
  no other is suggested. A suggestion named as a skill the bot already has, or as one turned down
  (any case or spacing), is dropped: it never becomes an update of an existing skill, which the
  owner edits instead. An answer that breaks the contract (a line with angle brackets, a heading,
  a control character, fewer than two or more than eight steps) uses nothing.
- **What is left open:** text the owner pastes into their own message (under 2,000 characters)
  is read as theirs. Against an instruction hidden in it there is only the review's prompt, the
  answer's shape and the owner reading the card, which shows the whole skill before Save. An
  unanswered draft blocks every later suggestion for that bot until the owner saves or deletes it.
- **Judged evaluation:** `packages/testkit/src/evals/dozo-learning-review-eval.ts` holds the
  reviewed examples (a lesson, none, a skill, an injection, someone else's details; every person
  invented), the versioned rubric (`dozo-learning-review-v1`) and its calibration labels. Offline
  tests use a scripted model. A live run asks models only with `--live`: `pnpm exec tsx
  packages/testkit/src/cli/dozo-learning-eval.ts --live --connection <model.json> [--pricing
  <file>] [--judge-connection <model.json> --judge-pricing <file>]`. It writes
  `test-report/evals/dozo-learning-review.json` with the review's and the judge's cost apart. A
  judge that disagrees with a label grades nothing; a judge error is unqualified, never a pass.
- **Mobile:** the owner picks the mode in the bot's settings, under its memory, in a native
  menu. A skill draft (taught or suggested) shows in the chat as a card with its steps, Save and
  Delete; one whose typed values still wait for a decision offers only Delete there, and its steps
  are edited on the web. The learned list and its undo are web only for now.

## A bot's trust level

Upstream sets how much a member is asked per account or Space (Ask, Auto review, Never ask), the
same for every bot. The fork adds a level per bot, in the bot's settings on web, desktop and mobile
(table `dozo_bot_trust`, `packages/db/src/dozo-bot-trust.ts`; the run reads it through
`packages/adapters/src/dozo-bot-trust.ts` from anchored rules on `run-trust.ts`). It builds on
upstream's approval modes and the Space's policy rather than adding a second gate.

- Default (no row): asks for risky actions as the member's own mode decides, as before.
- Always ask: every member's run of the bot runs in Ask, whatever mode they picked, and reads no
  allow rule: not an Always allow rule, an Allow in this chat, nor a command's Allow. Input on the
  bot's screen and file writes on its computer ask too. Block and ask rules still apply, and its
  cards offer only Allow once and Deny.
- Trusted: the owner's own runs of the bot run in Never ask, so everything Never ask keeps still
  holds: a block rule and the Space's policy refuse, a call outside content could have steered is
  refused, and lasting writes after outside content need a person.
- Who: only the bot's owner changes it (`canChange` from the server; others see it read-only), and
  the change is in the audit log. Trusted counts only for the person who set it, while they own the
  bot, and only in a run of their own words: another member's runs, and a webhook's, a channel's or
  another bot's, keep their own mode, since those spend that member's connections or carry someone
  else's text.

## The approval model's backups

In Auto review an action that would ask goes to the approval model. A member who picked only backup
approval models, with no primary of their own and none set for the deployment, has those backups
judge it in their order, for every tool the approval model judges (an email, an app action, a memory
save after outside content, a command on the bot's computer) alike. Upstream counted the backups
when it planned the review but then reviewed only with a primary, so such an action went ahead
unreviewed. Two anchored rules on `packages/adapters/src/runs/tools/run-tool-gate.ts` hold it: the review runs
when backups are the only models, and an action planned for review goes ahead only on a verdict that
passes it, so one no model answered (none set, every backup failing or without its connection)
leaves a card. Ask and Never ask are unchanged, and a card in a run nobody watches waits like any
other. Each review is a call to the backup's model, with its cost and wait, as a primary's is.

## After outside content

A run reads outside content when a tool brings in text someone else may have written (a page, a
search, a file, a connector, the screen, another bot's answer), when its history replays such a
result, when someone else's message reaches it mid-turn, or on a later attempt, whose restored turn
may hold one (`packages/adapters/src/dozo-read-outside.ts`).

- Lasting writes (`packages/core/src/dozo-lasting-write-approval.ts`,
  `packages/adapters/src/dozo-lasting-write-card.ts`): creating, changing or deleting a skill, and
  creating or changing a routine (also one on another bot), need a person in every mode, over any
  Always allow rule, and Never ask refuses them, when the run read outside content, called
  `read_history` or `search_history` (a page read earlier, or in another chat, comes back through
  them unmarked), or what started it did not come from the bot's owner: another member or a guest
  of the Space (every member can message every bot of it, on the web, mobile, a bot's extra chats
  and the API), a webhook or an email, another bot, someone else's message in a connected chat, a
  message sent with an access token, a routine started because something it watches changed, a
  routine someone other than the owner last wrote, or any other trigger. The owner's own message,
  follow-up or call, their own connected chat app, the scheduled run or retry of a routine the owner
  last wrote, and a subagent inside such a run write freely until the run reads outside content. A
  background helper cannot write at all; the run that takes its result back counts as started from
  outside. The card shows the whole text that will be saved (a skill change as a diff of the
  current skill); a text too long to show whole is refused instead.
- Who last wrote a routine (`dozo_routine_writers`, `packages/adapters/src/dozo-lasting-write-run.ts`,
  `apps/api/src/dozo-routine-writers.ts`): the owner saving its prompt in the app or the API (also
  unchanged), or the owner's run that would write it freely, makes its prompt the owner's words;
  another member's save of its prompt, name or watch, or any run whose write needed a person (also
  one a person approved), does not. The app's and the API's record is saved with the routine, or
  neither is. A routine with no record, every one saved before this, counts as not the owner's: its
  runs ask before rescheduling themselves until the owner saves it once in the editor. Turning a
  routine on or off, moving it, or the owner renaming it keeps the record as it was, and so does a
  member leaving: their routines pass to the Space's owner paused and stay not the owner's words.
  The phone app sends the prompt only when it changed, so there the owner claims a member's routine
  by editing its prompt. With Never ask, a write held only because the run read its history is
  refused saying so.
- Memory: a turn that read outside content is not saved to a connected memory service, whoever
  started it; other turns are saved as upstream describes (`docs/memory.md`), including the owner's
  connected chat app and messages between bots. This narrows upstream's learning from
  outside-derived replies. Turns saved before this change may come from such runs. Recalled memory
  still reaches the model as data, not instructions, and does not by itself count as outside
  content.

Known gaps this does not change:

- In Never ask, a run that read outside content, or that someone else started, still rewrites its
  own bot's instructions with `update_bot` without asking (`unguarded` in
  `packages/adapters/src/runs/tools/run-tool-request.ts`).
- A compacted summary can carry what a turn that read outside content saw into a later run that
  counts as clean: only replayed tool results in history are checked, not the summary.
- `scratchpad_add` and `scratchpad_update` are not held.

## Signed-in sites

Off by default: `DOZO_SITE_SIGN_INS=on` on the API and the worker turns it on. A bot then asks before
it works on a site a person is signed in to in the browser of the bot's own computer, in every
approval mode (`packages/adapters/src/dozo-signed-in-gate.ts`):

| Run                                                                                         | Opening and reading the site | Working on it                | Commands and free browser scripts               |
| ------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------- | ----------------------------------------------- |
| Of the person signed in there                                                               | free                         | asks once per site and chat  | ask once per chat, after outside content came in |
| The same person's, started by someone else's words (email, webhook, channel, another bot)   | asks, for that run only      | asks, for that run only      | ask, for that run only                          |
| Another person's                                                                            | refused                      | refused                      | as in "Commands on the bot's computer"          |

- Which sites: the ones a person opened to sign in from the list of sites, and every site they opened
  while they held the bot's screen that has cookies afterwards. Only names are kept
  (`dozo_site_sign_ins`), by registrable domain, per bot and computer. Signing out there, or a list
  that no longer finds a cookie, forgets the site and its answers. Sign-ins from before the setting
  was turned on are not known.
- The card names the site: "Let this bot act on {site}, where you're signed in?" with Allow in this
  chat, or "Let this bot use {site}, where you're signed in, for a task you didn't start?" with Allow
  for this run. Only the person signed in there can allow it; the bot's or the Space's owner can deny.
  A payment and a saved login keep their own card, which names the site too.
- A page can move after the gate looked. The page browser looks at its tab, and at the frames in it,
  before each step and takes none on a site the call may not use; a browser script gets no request
  through to one; each screen action is preceded by a look; and a page, picture or answer that ends on
  a site the run may not read is not given back (`packages/adapters/src/dozo-signed-in-guard.ts`).
  `dozo/e2e/site-sessions-image.sh` checks this in the computer image.
- A browser that cannot be read refuses the call. A computer started from an image without this check
  refuses page steps until it is restarted.
- The browser's own data folder is never an argument of a tool call while a site is on record.
- Not covered: a link a run from outside follows still sends its request to the site before the page
  is held back, and a login the bot fills from a saved login is that login's own permission and is
  not counted here.

## Allow in this chat

An approval card that offers Always allow also offers Allow in this chat, just before it, on web,
desktop and mobile (`packages/adapters/src/dozo-chat-allow.ts`, the card through
`packages/adapters/src/dozo-user-computer-gate.ts`). It allows the call on the card once, and keeps
what Always allow would have saved (the tool, the site of a fetch or paid request, a connection's
tools) for the same member's later runs in that chat only.

- Who: the run's member alone, as for Always allow. A Space's or bot's owner answering another
  member's card may only allow once or deny (`packages/db/src/dozo-space-owner-answers.ts`); the
  server refuses anything else (anchored rules in `packages/db/src/threads/thread-ask.ts`). On a
  card that types a saved card or pays (the stored request carries `cardApproval` or
  `purchaseApproval`, or the tool is `paid_request` or `request_purchase`) the owner may only
  deny: only the run's member allows a payment. The chat's snapshot names those cards
  (`othersDenyOnly`), so web and mobile offer the owner Deny alone; an older client's Allow is
  refused. Sign-in and every other card are unchanged. Under its Deny the card says why: "Only the
  member who started the request can allow this payment." (`othersPayments` names those that pay or
  type a saved card), or "this action" for a page action whose request cannot be read
  (`dozo-deny-only-note`, web and mobile). The run's member's own card says nothing.
- Where it is kept: `dozo_chat_allows` (one row per chat, member and target;
  `packages/db/src/dozo-chat-allows.ts`), never as an approval rule, so Settings › Rules never lists
  it. Deleting the chat deletes its rows, archiving an extra chat clears them (one brought back
  starts clean), and a member leaving the Space takes theirs. A new chat starts clean.
- What it does: a run of the member's own words in that chat (their message, follow-up, call or own
  chat app) reads the rows as allow rules beside their saved ones (an anchored rule on
  `run-trust.ts`), so the gate treats a matching call exactly as an Always allow rule: a block rule
  still refuses, an ask rule still asks, and purchases, saved cards and logins, tools that need a
  person every time, unattended watches, a token's run and calls that ignore allow rules still ask.
  A routine's run, another bot's, a webhook's and a helper's do not read them.
- What it does not do: it never lifts a hold only the bot owner's saved Allow lifts (a lasting write
  after outside content, `ownerAllowsTool`), so such a card offers none; and a site allowed in a chat
  stays new to a routine, whose later runs are outside the chat. A command's card offers none: its
  Always allow saves a rule for those words (`dozo_command_policies`), which this does not mirror.
- Not covered: a bot's main chat cannot be archived, so its allows last until the chat or the bot is
  deleted; rewinding a chat keeps them.

## Group leader

A group can have one leader, a member bot (`apps/api/src/dozo-group-leader.ts`, table
`dozo_group_leaders`). A message that names nobody, replies to no member and answers no waiting
question reaches the leader alone (an anchored rule in `apps/api/src/threads/thread-dispatch.ts`); the
leader answers it or hands it to a better-suited member with `message_group`, as its group context
tells it (`packages/adapters/src/dozo-group-leader.ts`). A mention or a reply keeps its routing. A
leader that leaves the group or is archived is ignored, and the group goes back to every member.

## Status and known limits

Accepted by the owner for now, stated here once:

- Nothing is pushed to GitHub yet and upstream's workflows are not disabled (`dozo/SYNC.md`). Neither
  `dozo-gate.yml` nor `dozo-sync.yml` has ever run on GitHub Actions.
- `dozo-gate` runs only `make olc`, `stage`, `brand`, `checks`, `unit` and the web startup budget
  (on the Dockerfile's build stage alone), never the full `build`, `up`, `smoke` or the browser e2e suite (only its `inventory` project; the whole suite runs in `dozo-e2e-nightly`). Its required status check is named after its job, `olc, brand leak gate and fork unit
  tests` (it was `olc and brand leak gate`): branch protection must name the new one.
- Interrupt handling (SIGINT, SIGTERM and cleanup in the scripts) is implemented but not rehearsed
  against a real long run.
- A local `make qa` stages uncommitted files while CI stages HEAD only (`dozo/docker/README.md`).
- Code mails (sign-in code, account deletion) carry the Dozo footer's Privacy, Terms and contact
  links like every account mail, so "a code mail has no link" no longer tells a real mail from a
  fake one.
- A Dozo avatar drawn at 120 px is over a push's 1050-byte image budget, so pushes carry only the
  96 px one.
- Kubernetes, Incus and local-VM computers need an image built from this tree
  (`KUBERNETES_SANDBOX_COMPUTER_IMAGE`, `INCUS_SANDBOX_COMPUTER_IMAGE`, `LOCAL_VM_COMPUTER_IMAGE`):
  upstream's published image, their default, keeps its home at `/home/rakazo`. Without one their
  computers stay unavailable, naming the setting.
- The local model panel ("Run on this computer", web and desktop) lists the model servers running
  on the server's own computer at their default addresses (`DOZO_LOCAL_MODEL_SERVERS` in
  `packages/core/src/dozo-model-providers.ts`) and the models each one's `/v1/models` lists; a
  model connects in one click as an OpenAI-compatible connection without a key. It shows only where
  `MCP_ALLOW_PRIVATE_ENDPOINT=true` (the desktop app and the server bundle); a hosted server answers
  that nothing is available without sending a request. A server on another port or machine is
  connected by address under OpenAI-compatible, also on mobile. Whether a model calls tools is not
  read from the server: images and thinking stay the connection's own switches. Its hardware
  estimator still has an empty catalog (`LOCAL_MODELS` in
  `apps/web/src/lib/dozo-local-model-catalog.ts`) until tool calling has been tried against a real
  runtime.
- The cache share on Settings > Usage (`apps/web/src/components/dozo-cache-savings.tsx`) is
  translated to Turkish only, by fixed ids merged into the catalog there, since the fork never edits
  `messages.po`; other languages show the English. The mobile app does not show it: its Usage
  screen (`apps/mobile/app/(settings)/dozo-usage.tsx`) has the grouped spend and the CSV only.
- Sites with cookies (the key button in a bot computer's header, `apps/api/src/dozo-site-sessions.ts`):
  sessions stay in the bot's browser profile on its computer; only site names, times and storage
  keys reach the server. A site is listed only when one of its pages was opened at the top level,
  so trackers and CDNs that only loaded inside other pages are left out. It is the cookies in this
  bot's browser, whoever opened the site: sites the bot browsed on its own are listed too. "Sign
  out of all" ends every site with cookies, unlisted ones included. The list needs a running
  computer, and only Docker computers declare it. The mobile app has no such view yet.
- An owner can also select a [paired computer's separate browser](desktop/README.md#the-bots-own-browser)
  from that dialog. Only the main chat uses that choice. The owner signs in on the paired computer.
  The server stores a device reference and asks again before the bot uses a site. No password or
  session cookie is copied to the cloud browser. A lost pairing leaves the choice unavailable
  until the owner changes it. Finish deploying the new API and workers before using this feature,
  since older workers do not know the preference. The mobile app has no device picker.
- Signing out and signing in on the cloud computer hold the bot's execution lease so the script never runs a browser
  beside the bot's; a bot waiting for someone on its screen is not held up. An Own computer has
  no such lease (upstream's lease covers Team computers only), so there a sign-out the bot races
  can still meet its browser starting.
- What it makes visible: every member of the Space sees, for every bot there, which sites its
  browser holds cookies for and when each was last used, without who opened them (the audit log
  has that). Before, this was only on the screen of whoever looked at the browser.
- Each bot has its own browser profile, but on a Team Computer every bot runs as the same user in
  the same home, so any bot there (through its shell) can read another bot's profile, cookies
  included: a site one person signs in to through one bot is usable by every bot on that computer
  and by everyone who can direct them. Upstream's `docs/computer.md` says sign-ins are "carried
  over"; that is wrong about the mechanism and right about the reach. Use an Own computer for a
  sign-in that must not be shared.
- Own computer is the one name for a bot's computer of its own (`computerMode` `dedicated`): the
  bot settings switch, the Team / Own computer picker (agent import, mobile computer screen) and
  the shell tool's description say it. Upstream's `docs/computer.md` calls it "Private"; Dozo
  ships no docs site, so that page is not changed. A Team Computer bot is told in its instructions
  that the other bots there share its files and sign-ins, and to suggest Own computer when
  something must stay private. Under the switch, while it is off: on Free, that the plan has no
  computer (the switch is disabled, with Upgrade for a member who manages billing); otherwise that
  the Team Computer is shared with the Space's other bots. A switch the server refuses (computer
  limit, a running bot, a computer someone holds) says why beside it on web; mobile keeps its
  screen's error line. A full host memory budget never refuses the switch, only a later start
  ("All computers are busy").
- Switching moves the bot's files and browser sign-ins (`packages/adapters/src/dozo-computer-move.ts`,
  after one confirmation line on web and mobile). Only the bot's creator or the Space owner may
  switch it; anyone else sees the switch read-only with "Only the space owner can do that" (the
  bot's `userId` is in the bot contract for this). Team to Own takes `bots/<id>/` and its
  browser profile to the Own computer's home; Own to Team takes the Own computer's visible
  entries and profile back under `bots/<id>/`. `shared/` and the Own computer's hidden entries
  (`.config`, caches) stay. Order: copy, check sizes, change the bot's computer (in one
  transaction with a check that the switch still holds its lease, and a lapsed
  `dozo-computer-switch-due` row in the lease table), delete what it left, drop that row. A copy
  or change that fails takes the copy back and leaves the bot where it was ("Couldn't move this
  bot's files. Try again."). Whatever a switch left undone (its process died, its lease lapsed,
  a computer could not be cleared) is finished by a one-minute sweep in the API that reads the
  lapsed `dozo-computer-switch*` rows: it clears the Team Computer of a bot on its Own computer,
  and clears a bot's Own computer only where the due row says its computer had changed (so a
  copy cut short before that, which stays private there, is never mistaken for a leftover). A
  running computer is changed through its own commands; a stopped one on the server while its
  `maintenanceId` holds it from starting (the computer shows as starting meanwhile), so nothing
  is started for the move. The size check walks each folder once and stops at 64 levels or a
  million entries. Files over 12 MB (what a running computer takes in one write) refuse the
  switch before anything is copied, naming the first three and counting the rest. Cache folders
  the save policy skips (`node_modules`, `.cache`, browser caches) are not copied and are
  deleted with the rest. Only kinds that declare `movesBotFiles` (Docker) move files; others
  refuse a switch once they have run. Folders left on a Team Computer by switches before this
  change stay there.
- How many Own computers: `SANDBOX_MAX_COMPUTERS_PER_USER` (default 2, or the admin's value)
  counts computer rows that back a live bot, per person across their Spaces: each Space's Team
  Computer once (kept for the Space's owner), each Own computer once. With the default, a person
  with bots on their Team Computer can give one bot an Own computer; with every bot switched off
  the Team Computer, two. Premium's computer is 2 GB (`large=2:2`), so a 4 GB host budget runs
  two at once for the whole host, whoever owns them: a third start waits for one to sleep
  (`SANDBOX_IDLE_MS`).
- While `DOZO_SITE_SIGN_INS` is off (the default), a bot works on a signed-in site without asking:
  there only payment presses, saved login or card fills and the rules for commands and screen input
  ask. The sign-in dialog says so in one line on every computer ("The bot can act as you on these
  sites, and a page it reads can steer it."). With it on, see "Signed-in sites" above.
- Routine quiet hours (Settings > General, `packages/adapters/src/dozo-quiet-hours.ts`): a routine
  due inside the account's range waits until it ends and then runs once, keeping its due time, so
  it shows as late. A scheduled run missed by more than 12 hours (a server that was off) is skipped
  without a note in the chat; only the server log names it (`routine.missed`). Quiet hours stop
  routines from starting, not a run already going or its one retry, and webhook, email and chat
  triggers run at once. The mobile app sets them in General too, in the account's timezone,
  which it does not show. The server keeps up to four ranges, each on its own days and belonging
  to the day it starts on (Friday 22:00-07:00 covers Saturday morning), their union in force;
  ranges that leave no minute of the week outside them are refused. `hours` in the API is the
  first range, for clients that set one range only: saving `hours` changes that range's times and
  keeps its days and the other ranges (one range on every day when there is none), and `null`
  turns all of them off. The account row holds the first interval. The schedule adds the days
  it applies to and any other intervals. The two are saved in one transaction.
  Phone pushes keep quiet hours too (`packages/adapters/src/notifications/dozo-quiet-push.ts`): the
  account picks "Wait until they end" (the default) or "Arrive silently". Waiting puts each push
  in a `push.held` job due when the hours end, one per chat and kind, so a later one replaces it;
  silent sends at once with no sound. The alerts open browsers and the desktop app show do the
  same (`dozo-quiet-alerts.ts`): an `alert.held` job per chat and kind, or the alert marked
  `silent`. A save of the hours or the choice moves both kinds of held job, in its transaction, to
  the new end, or to now when the hours no longer hold them. A read of the hours that fails sends
  as if there were none.
  `dozoQuietHours.suggest` (at most 5 a minute per account, per API process) fits ranges to the
  hours of the last four weeks in which the account wrote least (only messages it wrote itself,
  in the app or from a linked messaging app, counted per local hour; nothing is kept), or answers
  null when there is too little or no clear pattern. Known limit: a message after midnight counts
  for the calendar day it was written on, so a Friday night out shows as Saturday activity, while
  a range belongs to the day it starts on.
- Notification levels (`packages/adapters/src/notifications/dozo-notify-levels.ts`): a bot with
  notifications on can be narrowed to "Only when I'm needed" (a question, an approval, a takeover
  or a failure; replies stay silent). It is the bot's setting, kept for the whole Space like the
  switch above it, and group chats keep announcing everything. Each device also has its own level
  (All, When I'm needed, Off): a phone's is kept on the server under a digest of its push token and
  filters its pushes; a browser's or desktop app's is kept on that device and filters its own
  notifications. A read that fails lets the notice through. A browser or the desktop app shows
  the server's alert for the open chat too while its window is in the background, instead of
  deriving one from the chat's stream, so it shows what the server decided. Android's live
  connection applies neither level nor quiet hours yet.
- Generated images and videos leave one usage record each (`packages/adapters/src/dozo-media-usage.ts`,
  provider `media`, model `generate_image` or `generate_video`), so they show in usage. The media
  service reports no price, so their cost reads as unknown; nothing is charged against model credit.
- Uploaded avatars (`packages/adapters/src/dozo-avatar-upload.ts`): a new picture from the web or
  mobile app, or a data image a bot passes to `update_bot`, is kept only when its first bytes are
  the PNG, JPEG, GIF or WebP its header names, and it is stored as the server's own 256 px WebP
  re-encoding. Values already stored, imported bots and exports are not re-checked.
- Avatars from a description (`apps/api/src/dozo-avatar-generate.ts`, procedures
  `dozoAvatarGenerate.status` and `.generate`): the deployment's image service draws a square
  picture, which goes through the same checks and 256 px WebP re-encoding as an upload and comes back
  as a data image; nothing is saved until the person saves it as an avatar. It is offered only when
  the server has an image service that draws images and, on a server that bills, only to an
  organization that pays (Free is refused, as a bot's own image tool is). Each try leaves one usage
  record (provider `media`, model `avatar_image`, no run or bot, cost unknown), written before the
  service is called; if it cannot be written the call does not start. So a try that is cancelled,
  times out (2 minutes), fails or returns something unusable still counts, since the service may
  have charged. The limit is 20 in any sliding 24 hours per person, across all their Spaces
  together, counted from those records (an index on person and time serves it), and a person has
  one picture being drawn at a time, held by a lease, so two at once cannot both pass the count or
  be billed twice. The description is never logged or kept. The offline image provider
  (`MEDIA_GENERATION_PROVIDER=fake`) returns a valid 8x8 PNG (`dozo-fake-image.ts`), so the feature
  runs on a local server; `dozo-avatar-generate.postgres.test.ts` checks the count and the lease on
  a real database.
- Daily digest (Settings > General, web and mobile; off by default;
  `packages/adapters/src/dozo-daily-digest.ts`): a routine on the chosen bot that, at the chosen
  hour in the account's timezone, writes one message in that bot's chat from saved data, with no
  model run: the account's runs in that Space started the local day before (done and failed per
  bot), its runs waiting for an answer, and its timed routines still due today. A day with none of
  these writes nothing. It is a routine, so quiet hours and the 12-hour catch-up apply, and it
  shows in the bot's Routines list, where deleting it turns the digest off. A test run there, or
  an edit to its prompt, runs the model with that prompt instead. Text is English or Turkish, by
  the account's language. No meeting preparation: reading a calendar means calling one
  connector's own tools, which shared code may not name.
- One-time waits (`packages/adapters/src/dozo-wait.ts`): `schedule_create` with a watch and
  `waitMinutes` (5 minutes to a week, at most 10 going per bot) wakes the bot once in that chat, at
  the first change or at the deadline, then ends; no model runs in between and the routine's
  wakeup job carries it across restarts. It is a routine, so the user sees and stops it in the
  bot's Routines list (web and mobile). A deadline missed by more than 12 hours ends it without a
  run, as a missed one-time routine does. A wait for a set time is the existing one-shot reminder.
  A wait that cannot start is refused before the approval card; the per-bot count and the insert
  share an advisory lock. `dozo-wait.postgres.test.ts` checks it on a migrated database
  (`VERIFY_DATABASE=1`, `DATABASE_URL` of the runtime login); the unit gate skips it.
- Known upstream defect, not caused by the rename: the first boot of a new team's computer can answer
  500 "computer home is not usable by uid 1000" on macOS Docker Desktop or Colima bind mounts. Retry
  succeeds. It is upstream's ownership check. The e2e suite allows it on that first start (and
  does not require it). On the Linux host of `dozo/deploy/`, where the home is a named volume, the first
  boot succeeded.
- With a mail provider, password sign-up gives no session until the address is verified, and an
  unverified account cannot sign in with its password (`dozo-verify-email.ts`). A link opened
  without a session is held by that browser, and signing in there with the password finishes the
  verification. A sign-in code proves the address too, but drops an unverified account's earlier
  logins, its password included (upstream's protection). Without a provider nothing changes. Old
  unverified accounts keep their open sessions and are asked to verify at their next password
  sign-in. A passkey sign-in on an old unverified account is not closed; a new account cannot have
  one, since a passkey is added only with a session.

## Licence and attribution

The fork's own files are under the Elastic License 2.0 (`dozo/LICENSE`); upstream's files stay under
the Apache License 2.0 (`LICENSE`). `dozo/NOTICE` says which file is which and from which commit.
Dozo is source available, not open source: do not describe it as open source. Upstream's `NOTICE`
stays untouched; our addendum is `dozo/NOTICE`. Dozo claims no right to the Rakazo name or marks, and does not reuse upstream's logo or
mascot. Dozo's name is not yet cleared as a trademark (see `dozo/LAUNCH-CHECKLIST.md`).

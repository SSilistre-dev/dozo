# Launch checklist

What the owner must decide or supply before going public. This is the one list of owner actions and
placeholders. "Blocks launch" means do not open to the public without it. "Can follow" means it can
ship after.

To find every upstream image name still in the branded tree, run the leak gate with `--launch` on a
stage (`dozo/brand/README.md`, CLI). It is not part of any gate. Placeholder addresses
(`dozo.example`) fail every gate already.

- [ ] **Domain** (blocks launch). No `dozo.example` placeholder reaches a user any more (`apply`
      fails on one; `dozo/brand/README.md`, Known gaps). Still open: the desktop app's default
      server address (`apps/desktop/src`, outside the brand scope).
- [ ] **Hosted pre-release** (blocks opening it to anyone but the owner). The stack runs closed on
      the owner's host (`dozo/deploy/README.md`). Tried there: the owner's account and sign-in, a bot
      computer's screen, control and isolation, the live stream across restarts, a daily backup with
      a restore check, the health check and the response headers. Still open, all the owner's:
  - Docker address pools on the host: other projects hold all of them, so a bot computer starts
    only while one is free (`dozo/deploy/README.md`, Bot computers on a shared host).
  - A copy of the backups off the host, and somewhere for the health check to report to.
  - A model connection: nothing that needs a model has been tried there (chat, bot runs, routines).
  - A rehearsal of a host restart and of a full restore.
  - The CDN's injected analytics script, which the app's CSP blocks on every page: turn it off for
    this address.
- [ ] **Before sign-up opens** (blocks `SIGNUPS_ENABLED=true`). Set `RAKAZO_ADMIN_EMAILS` to the
      owner's verified address and open `/admin` on the host (`dozo/deploy/README.md`, Admin page):
      the account list, one suspend and restore of a test account, and one Stop of a running
      computer have not been tried there. Mail must work first: without a provider nobody can
      verify an address or reset a password.
- [x] **GitHub owner and repo**. `github.com/SSilistre-dev/dozo` (`dozo/brand/brand.json`, `urls`).
- [ ] **Publish and enable CI** (blocks launch; what is published so far: `dozo/README.md`, Status
      and known limits). Disable upstream's workflows before the first push, create `upstream-main`
      on origin, set the secret `DOZO_SYNC_TOKEN` and the required status check: `dozo/SYNC.md`.
- [ ] **Logo, remaining parts** (blocks launch for desktop and mobile only). The logo is approved and
      applied to the web icons, and to the desktop and mobile icons, splash, widget and Icon Composer
      layer (`dozo/brand/README.md`, Logo; the files were checked as images, not yet on a device or in
      a packaged build). Still open: look at them in a real macOS build (Xcode 26 compiles the bundle),
      an Android launcher with themed icons and the iOS widget; and whether the in-app bot avatars should
      be redrawn from the approved mark. Do not reuse upstream's logo or mascot.
- [ ] **Welcome-mail hero image** (can follow). The mail goes without one: the art is in
      `dozo/brand/assets/mail/welcome.png`, but nothing hosts it on the landing site. To use it, host it
      there and add an anchored rule linking it.
- [ ] **Privacy policy, terms and refund pages** (blocks launch: awaiting a lawyer's review). Written
      and linked: `dozo/landing/privacy/`, `terms/` and `refunds/`, in English and Turkish, and two
      rules in `dozo/brand/brand.json` point the app's privacy and terms links at them (upstream's
      `AI_PRIVACY_URL` and the mobile paywall's terms link). Still open, all the owner's: a lawyer's
      review, above all of what the pages leave out on purpose (governing law and court, a postal
      address, a minimum age, transfers of data abroad, tax and invoices); the "last updated" date
      if the pages go live on another day; and the pages' address when the domain changes
      (`dozo/landing/README.md`). The pages describe the service as deployed: if one of
      `ANALYTICS_PROVIDER`, `SENTRY_BROWSER_DSN`, `DUB_API_KEY`, referrals or
      `WELCOME_EMAIL_ENABLED` is turned on, the privacy page is updated first.
- [ ] **Our own docs** (blocks launch). Bots fetch upstream docs at `rakazo.com/docs/*`, mainly from
      `packages/adapters/src/tools/builtin-skills.prompt.ts`, plus `packages/core/src/primitives/user-error.ts`. Until
      our docs exist, bots answer from upstream's. Host these pages (as `.md`, and the HTML index) and
      map the base URL in `dozo/brand/brand.json`:
  - `docs.md`, `docs/`
  - `account.md`, `approvals.md`, `bot-secrets.md`, `bots-and-chats.md`
  - `build-a-plugin.md`, `build-a-plugin/`
  - `computer.md`, `desktop-app.md`, `fleet-management.md`, `groups.md`
  - `import-an-agent.md`, `integrations.md`, `memory.md`, `messaging-apps.md`
  - `mobile-app.md`, `models.md`, `routines.md`, `skills.md`, `spaces.md`
  - `self-host.md`, `self-host-configuration.md`, `voice-and-calls.md`
  - `troubleshooting/#mcp-oauth-redirect-mismatch`
- [ ] **Support and contact email** (blocks launch). Supply the address and set it in
      `dozo/brand/brand.json`. Done for the repository, without an address: security reports go
      through GitHub private vulnerability reporting (`.github/SECURITY.md`), questions and bugs
      through GitHub issues (`.github/ISSUE_TEMPLATE/`). The root `SECURITY.md` and `CONTRIBUTING.md`
      stay upstream's and still show upstream's addresses to anyone who opens them.
- [ ] **Image registry** (blocks launch for published images). Choose the registry and image names,
      publish the server and computer images, then replace `PUBLISHED_IMAGE_REPO` and the
      `ghcr.io/elie222/rakazo` image names (allowed in the gate until then; `--launch` fails on them).
      Until then disable self-update.
- [ ] **Trademark check for "Dozo"** (blocks launch; not done). Search the relevant registries and
      markets before public use. If it fails, the name lives in `dozo/brand/brand.json`, so a rename
      is a rule change.
- [ ] **Billing, OAuth and listing names** (blocks launch if the feature is on). Create our Stripe
      products, prices and names (upstream billing code is `apps/api/src/billing/billing.ts`; use env
      configuration, never code edits). The plans and the one place their prices change:
      `dozo/README.md`, Hosted plans. Set our names in OAuth consent screens, the Slack, Discord and
      Telegram apps and the OpenRouter listing. Owner's decision: the product is source available
      (Elastic License 2.0 for the fork's own files, see `dozo/NOTICE`), free to run on your own
      server, and also a hosted SaaS that runs on our servers; payment is not live yet, so the landing page shows
      Free and Premium (Coming soon) (`dozo/landing/README.md`).
- [ ] **Android build name** (blocks launch if the Android build is offered). Publish the APK as
      `dozo.apk` under the release tag the download URL names.
- [ ] **Third-party catalog branding** (decision). The xAI/Grok plugin catalog and import text name
      other vendors, not Rakazo. Decide whether to keep them.
- [ ] **iOS app** (can follow). `dozo/mobile/build.sh sim` builds upstream's mobile app as Dozo for
      the simulator only. Before anyone gets it on a phone, the owner decides or provides: the
      lasting bundle id (`dev.ssilistre.dozo` and its extensions were chosen without the owner; it
      is one line in `dozo/brand/brand.json`, and changing it after release loses each user's
      session), an Apple Developer team with the app, its three extensions and the app group
      registered, signing, a TestFlight group, the store listing (category, age rating, privacy
      answers), and whether push notifications and calls are wanted: they need the server's own
      APNs key and an Expo project of ours, and the server still names upstream's bundle id as its
      push topic and in its app-association file. What is off until then: `dozo/mobile/README.md`.
- [ ] **iOS home-screen widget** (can follow, blocks an archive that ships it untested). The
      "Waiting on you" widget was written without a Mac: compile it and run the checklist in
      `dozo/mobile/README.md` (Home-screen widget). In the Apple Developer portal, assign the App
      Group `group.dev.ssilistre.dozo` to `dev.ssilistre.dozo.widgets` as well (not known to be
      done); without it the widget only ever shows the app's mark.
- [ ] **Desktop and Android apps** (can follow). Store listings, the Electron and Android ids and
      signing are out of phase 1. The `apps/desktop` and `apps/mobile` release
      workflows must stay disabled until then. The fork's own macOS app (`dozo/desktop/`) is a
      universal build. `dozo/desktop/build.sh` signs it with a Developer ID and has it notarized,
      but only on a Mac that holds the owner's settings file (`dozo/desktop/README.md`, Signing and
      distribution): CI does not sign. Its bundle id (`dev.ssilistre.dozo`) was chosen without the
      owner; changing it later loses each user's saved server and session. Its Windows installer
      (the `dozo-desktop-windows` workflow) is unsigned and has not been run on Windows: handing it
      out needs a first run on a real Windows computer and a code signing certificate (SmartScreen
      warns without one).
- [ ] **Marketing site** (can follow). `apps/www` is out of phase 1 scope. A static page is in
      `dozo/landing/`, open to search and answer engines (`dozo/landing/README.md`). The owner submits
      the sitemap to Google Search Console and Bing Webmaster Tools.
- [ ] **Community links** (can follow). Upstream's Discord and App Store badges stay in upstream's
      README text. Decide whether to keep them below our fork notice.

## Before Premium goes on sale

Premium is shown at $49 as Coming soon and cannot be bought. Every item below is done before
`DOZO_PLANS_ON_SALE` lists it.

- [ ] Host capacity is known: cores, RAM, disk, backup location and monthly cost;
      `RAKAZO_COMPUTER_MEMORY_TOTAL` is set from a fresh reading; $49 covers the cost per 2 GB slot.
      (owner, then engineering)
- [ ] Disk in computer homes is capped or counted in shared space. (engineering)
- [ ] Sales open in batches the host can carry (about 10 customers at `4g`), and no Premium Plus
      grant runs on the live host. (owner)
- [ ] Billing shows hours used of 100 and the reset date. (engineering)
- [ ] The card's numbers match the meter: one live `computer_runs.size` is checked to be null, and a
      test holds the card to `dozo-plans.ts`. (engineering)
- [ ] Terms, refunds and privacy are final: the price, that hours count while the computer is on,
      that unused hours do not carry over, that a full host can refuse a start with nothing charged,
      and that a cancellation ends at the period end. The lawyer review above is done. (owner:
      lawyer; engineering: copy)
- [ ] Checkout, cancel and "keeps working with your laptop off" are tried end to end on live.
      (engineering)
- [ ] One release flips everything: `DOZO_PLANS_ON_SALE` gets `pro`, the seal stamps red, Billing and
      the card gain a button, Upgrade returns, the JSON-LD offer comes back as `InStock`, llms.txt and
      the vs pages are updated, and no "not on sale" text remains. (engineering)
- [ ] Mobile: web-only or in-app purchase is decided; the store review notes say so, and the store
      build still shows no price. (owner)
- [ ] Self-hosted and desktop servers lose nothing to Premium; the Free claim is tried on macOS and
      Windows against the hosted server. (engineering)

# Speed measurement (`make hiz`)

Repeatable, read-only speed measurement of the landing pages and the app through one real Chromium
(the live CDN refuses plain scripted requests, so there is no `curl` mode).

```
make hiz                                   # live: https://dozo.bot and https://app.dozo.bot
HIZ_SITE_URL=http://localhost:8080 HIZ_APP_URL=http://localhost:3000 make hiz   # a local stack
```

Docker only: the Playwright image of the version `apps/web/package.json` pins, `--network host`,
npm cache volume `dozo-e2e-npm`, `--cpus 3 --memory 6g` (as `make canli`). Lighthouse and
puppeteer-core are pinned in `package.json` and `package-lock.json`; their versions, the Chromium
version and Lighthouse's `benchmarkIndex` per run are in every report.

## What it measures

1. Lighthouse (performance category) with its default mobile settings and the `desktop` preset,
   `HIZ_RUNS` runs each (default 5), on: the landing `/` and `/tr/`, the app's sign-in page, the
   signed-in `/app`, and the first chat of the trial account (`/app/<first bot id>`; "ölçülmedi" when
   the account has none; nothing is ever created). Reported as medians: score, LCP, FCP, TBT, CLS,
   Speed Index, JS transfer size (sum of script resources). Each run's diagnostics (render-blocking
   resources, unused JS/CSS, cache lifetimes, LCP and layout-shift elements, with their URLs and
   sizes) are in `results.json`; `RAPOR.md` lists the top five of the median run for every page under 90.
2. A second pass over the signed-in `/app` and the chat page, `HIZ_RUNS` cold loads each: every
   `/rpc/<procedure>` call from Chrome DevTools Protocol network events, with duration and time to
   first byte (request start to first response byte), p50 and p95 per procedure and overall; the
   document's time to first byte; and the first byte of the calls still open when the window ends
   (the streams: `notifications/subscribe`, `threads/subscribe`).

Signed-out pages are measured before the sign-in, because the sign-in page sends a signed-in browser
away. The one sign-in per run goes through the real form (the live limit is 10 per 15 minutes per
IP). Every run asserts the final address, a 200 for the main document and that it did not land on the
sign-in page; a run that fails is listed under "Sayılmayan koşular", never counted, and the verdict
is `HIZ: FAIL (...)`.

The app keeps `notifications/subscribe` open, so the network never goes quiet: Lighthouse is given
`maxWaitForLoad` of 20 s instead of its default 45 s, and a run that reached it carries Lighthouse's
"too slowly" warning (counted in `RAPOR.md`).

## Variables

| Variable                           | Default                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| `HIZ_SITE_URL`                     | `https://dozo.bot`                                                                           |
| `HIZ_APP_URL`                      | `https://app.dozo.bot`                                                                       |
| `HIZ_RUNS`                         | `5`                                                                                          |
| `HIZ_ACCOUNT_FILE`                 | `~/.config/dozo/canli-hesap.json` (`{"email","password"}`, mounted read-only, never printed) |
| `DOZO_STACK_LOCK`                  | `/tmp/dozo-yigin.lock` (waited for; a caller already holding it sets `DOZO_HIZ_LOCKED=1`)    |
| `DOZO_E2E_CPUS`, `DOZO_E2E_MEMORY` | `3`, `6g`                                                                                    |

Output: `dozo/.stage/hiz/<timestamp>/` with `results.json`, `RAPOR.md` and `verdict.txt`. Last line
`HIZ: OK` (exit 0) or `HIZ: FAIL (...)` (exit 2); usage errors exit 64. Not part of `olc` or `qa`.
Numbers from a laptop, a CI runner and this host are not comparable; compare runs from the same host.

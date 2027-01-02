# Dozo landing page

Plain static files, no build step: open `index.html` or run
`python3 -m http.server 8080 --directory dozo/landing`.

It is not part of `apps/www`: that Astro site is upstream's and is not edited by hand, and one
static page needs no framework. Publishing: `dozo/deploy/README.md`, "Landing page".

Languages: English at `/` (`index.html`, `404.html`) and Turkish at `/tr/` (`tr/`). Each language is
its own hand-kept static page, so it works without scripts and previews show the right language;
the CSS, script and images (the dragon too) are one shared copy. The home, legal and support pages have no
generator: a second copy of their markup is cheaper than a build step, a generated tree to keep in
step and a deploy that knows about both. The comparison pages are the one exception (below).
`dozo/e2e/landing-pages.test.mjs` (part of `make olc`) holds every language to the English page's
structure: same tags, attributes, link targets and text slots. The words the home page's script shows
are `data-*` attributes on the page, not strings in `landing.js`. Nothing redirects
by browser language; the header links are the only switch. The server remembers the switch in one
cookie (`dozo_lang`, a year, set and read only by `dozo/deploy/site.nginx.conf`, no script): the
home address sends a visitor who chose Turkish to `/tr/`, and the English link on a translated page
carries `?lang=en` to end that. Links to the app carry the page's language as `?lang=`, which the
app's sign-in page reads (`apps/web/src/pages/dozo-auth.tsx`).

Theme: the system's light or dark scheme, also when it changes, unless the address says
`?theme=light` or `?theme=dark`. Without the script the page is dark. Every page loads `theme.js` in `<head>`, the one
copy of the theme logic, so it paints in its theme (its one other job: telling the footer's maker line when it comes into view, below); the header button switches it and the choice
travels in the page's address and in its links to the site's other pages. Nothing is stored, so the
privacy pages' one-cookie statement stays true. The home page's own script is `landing.js`, loaded with `defer`.

Maker's line: every footer ends, under the licence line, with a small Dozo face writing out a
saying in Japanese and Turkish, and the `ssilistre.dev` signature as a status chip. They are the
maker's seal, so the same two lines stand on every language's pages and are not translated; only the
signature's accessible name follows the page. The Japanese line, the face and the thinking bar are
hidden from screen readers so the saying is read once. The motion is the hero's own (the thinking
shimmer, a caret, the bots' blink and the working pulse, here in the logo band's red) and plays once,
when the line first comes into view: `theme.js` sets `js` on the page and `on` on the footer, and only
those classes hold the words back (`.maker` in `landing.css`). Without the script or with reduced
motion the line is simply there. `dozo/e2e/landing-footer.test.mjs` holds every footer page to it.

Legal pages: `privacy/`, `terms/` and `refunds/`, one `index.html` each per language, linked from
every footer. `delete-account/` is built the same way (the stores require a web page that explains
account deletion) and is linked from the privacy page, not the footer. `support/` is the stores'
Support URL: the same template, but indexable and listed in `sitemap.xml`; it points to the contact
address, the deletion page and the legal pages. Plain text under the landing page's header and footer. They state only what the code does (the data flows were read
from the code) and what the owner's own published policies say; a lawyer has not reviewed them
(`dozo/LAUNCH-CHECKLIST.md`). The app's privacy and terms links open them through two anchored rules
in `dozo/brand/brand.json`. A value only the owner can supply is written `[[NAME]]`, and `make olc`
fails while any page holds one. When the code changes what is collected, kept or sent (a new
cookie, a retention period, a provider), change the pages in both languages in the same PR.

To add a language: copy `tr/` to `<code>/` and translate it, add its `hreflang` link and header
link to every page (the legal pages too), and copy the two `/tr/` locations and the two `tr` lines of the language cookie in `dozo/deploy/site.nginx.conf`. The test
names whatever is missing. `og.png` carries English words and is shared by every language.

The site is `dozo.bot` and the app `app.dozo.bot`. A domain change touches `og:url`, `og:image`,
the calls to action, every page's `canonical` and `hreflang` links, `dozo/e2e/landing-pages.test.mjs`
and the site links in `dozo/brand/brand.json` and the `dozo-*` files that name it (`git grep`).

Search and answer engines: the site is open to them. `robots.txt` allows every crawler, names the
AI crawlers each vendor documents and points to `sitemap.xml`, which lists the two home pages, the two
support pages, the comparisons' index and the comparison pages with their `hreflang` alternates. The legal pages and the deletion page stay `noindex` (plain boilerplate with no search value;
crawlers still follow their links) and are not in the sitemap, like the 404 pages. `llms.txt` is a
short factual summary for answer engines: its prices are held to the page by the test. Each home
page carries one JSON-LD block (Organization, WebSite, SoftwareApplication with the one offer that can
be had today, Free; a coming-soon plan is no offer).
It is a data block, so the CSP's `script-src 'self'` does not apply to it. No FAQ or rating markup:
the page has neither. `www.dozo.bot` redirects permanently to `dozo.bot` in `site.nginx.conf`. A
fixed `canonical` on every page covers `?theme=` and `?lang=` addresses.

The repository is published at github.com/SSilistre-dev/dozo. The header and footer navs link to
"GitHub", the footer's "Licence" to `dozo/NOTICE`, and "Self-host" and the self-host links to the fork
guide, `dozo/README.md` (the upstream guide names the upstream product).

## The home page

One left axis on a 1120 px grid, dark first, tone instead of lines. Red is spent in three places only:
the logo band, the dragon and the seal (承認) an approval leaves; nothing else on the page is red.
Order: the hero and its window, six panels (a scene and its words, sides alternating), one sentence
over a band of waves, the plans, the close ("どうぞ / Go ahead." and the same Download button), the
footer. The big kanji behind headings (画面, 承認, 日課, 記憶, 接続, 予備, 料金, 仲間) and the seals'
words are motif, the same in every language, and hidden from screen readers.

- **Hero.** The headline, the lede (it names the product: `landing-seo.test.mjs`), one primary action,
  Download, beside "Self-host for free" and the plain macOS (Apple silicon), Windows, Linux and iOS links (`#get`, the
  fixed release asset names `releases/latest/download/Dozo-macOS.dmg`, `Dozo-Windows-x64-setup.exe`,
  `Dozo-Linux-x86_64.AppImage`, and the App Store listing, the same address as `IOS_APP_STORE_URL` in
  `dozo/brand/brand.json`). Without the script Download opens the latest release page; `landing.js`
  points it at this system's build, at the App Store on iPhone and iPad, and on other phones turns it
  into "Send to my computer" (the share sheet, else the address copied). Phones show "Use it in
  your browser" (`.web`, hosted sign-up in the page's language) and hide the self-hosting and
  download links. A direct link to `#get` from the app's checklist opens the downloads on phones
  too. When the main button already opens the App Store, the list omits the duplicate iOS button.
  A new release needs no edit here. Renaming an asset breaks the links, which work only while the
  latest release is a published desktop release. The iOS pill (and on iPhone the App Store button)
  carries one bot (`.peek`) that rises over its edge once.
- **The window** is real text and real buttons: the bots with their sidebar states (the app's own
  words: "Needs an answer", "Working…", else the last message), the chat that opens on Sora's ask
  with "Allow once" and "Deny" (the approval card's buttons in `packages/adapters/src/approvals/
  approval-ask.ts`), and Sora's computer with "Take control" / "Hand back control". At 1280 x 800 and
  390 x 664 the ask and its buttons are fully on the first screen. Allow lands the red seal and says
  what happened in the page's one `role="status"`; an 8 second demo timer allows it only while the ask
  is in view, the tab is visible, motion is allowed, Pause is off and neither pointer nor focus is in
  the window, and then the result line and the sidebar both say the demo timer did it. The scene rests after an outcome and
  starts over once it has left the screen.
- **Panels.** Each shows a small copy of an interface the app has, with example data
  (`example.com` addresses, invented names) and no plan or price words: the bot's computer; asks first
  (an email draft with Send and Discard, approval cards with Allow once and Deny, the command card's
  "Run on the bot's computer?"); Routines (their schedule wording from `packages/core/src/routines/
  schedule.ts`, "Paused", "Running" and the on/off switch); memory ("Learn from chats", off by default,
  and "Learned" lines each with Undo, `dozo-learning-section.tsx`); Integrations by kind only, never a
  third-party app's name, and the bot API, the `dozo` command and the MCP endpoint by their real path,
  command and tool names (`dozo/api/openapi.yaml`, `dozo/cli`, `apps/api/src/dozo-mcp.ts`); the iPhone
  app as a chat (the Dozo build sends no push notifications, so no lock screen), where it runs, and a
  backup model's reply with "Answered by …" in its menu as in the app (a backup answers only where a
  bot has backup models or the person pooled connections: `dozo/README.md`, Model pool). The ask
  cards use the server's own titles: "Sign in to … with …?" and "Pay with … on …?" with the receipt
  lines (`packages/adapters/src/secrets/vault/vault-card-use.ts`), "Allow …?" for other tools. A new panel or line needs the
  same check against the code, and nothing that ships only with a new mobile build.
- **Words in the script.** The words `landing.js` shows (outcomes, labels it swaps) are `data-*`
  attributes on the page, so each language carries its own; `landing-pages.test.mjs` fails when the
  script writes a word of its own.
- **Without the script** every scene is its first frame: the bots are drawn from the page's inline
  `<symbol>` sprite, and the scene's buttons show as plain words. With reduced motion nothing moves,
  outcomes swap at once, Pause is hidden, and a live change is followed. One scene moves at a time
  (the one most in view, never in a hidden tab); there are no scroll reveals or loops without a state.
- **Phone.** Scenes are shorter and their secondary rows hidden (`@media (max-width:639px)`), keeping
  the page about 6,500 px tall at 390; every tap target is 44 px.

**The dragon.** Three images, `dragon-hero.svg` (the whole animal around the hero window, 1240 px and
wider), `dragon-head.svg` (its head over the window's corner on narrower screens) and
`dragon-plans.svg` (asleep over the plan cards, eyes closed while Premium is not on sale). They are
written by `dragon.mjs` (plain Node, no dependency): a scaled body along a spine, with the logo mark as
its head, and no scales where the window or a card covers them. Its visor (the band the eyes sit on) is
night blue, `#1F2A44`, with cream eyes, in both themes and nowhere else on the site: the dragon is an
agent like the bots, but a special one. Being images, one cached copy serves
both languages instead of about 60 kB of paths in each page; the site's CSP allows no `<style>` in
them, so every colour is an attribute. An awake head's open eyes are not in its image: they are a
few lines of SVG in the page right after the `<img>`, with its box and viewBox, cream on the visor,
and `landing.js` moves and
blinks them as it does the bots' eyes; without the script they look straight ahead. Edit the spine
in `dragon.mjs`, run it in the Node image (`node dozo/landing/dragon.mjs`, which also rewrites the
eyes in the two home pages; `vs/build.mjs` writes them in the comparison pages) and commit both;
`dozo/e2e/landing-dragon.test.mjs` fails when the committed images or eyes differ from what it writes. The hero's draws itself once on load (a mask sweeps from
head to tail, `landing.css`), only with the script and with motion allowed.

**Plans.** The "Hosted plans" band shows the two plans the server offers as cards, equal in weight.
Free shows its monthly price and a hosted sign-up button (the only other one is the hero's phone
link). Premium says "Coming soon" in
plain text beside an unstamped grey seal (近日, dashed, no red: the red seal means a real approval),
its price muted with "Price may change before it opens.", and has no button or link; Premium Plus is
not offered and has no card. Under the cards show only the model connection, running Dozo yourself
(links to `#get` and the self-host guide) and one link to the comparisons; a closed "Details" holds when
computer time counts, the licence and the unsigned Windows and Linux builds (edit that line when a
package is signed). The prices, computer hours, file storage, the
computer's vCPUs and memory, the number of computers and whether Premium is on sale are read from the
code by `dozo/e2e/landing-pages.test.mjs` (`BYOK_TIERS` in `packages/contracts/src/billing/billing.ts`,
`dozo-plans.ts` with `DOZO_PLANS_OFFERED` and `DOZO_PLANS_ON_SALE`, and the default
`RAKAZO_COMPUTER_SIZES` in `dozo/deploy/compose.deploy.yml`); once Premium is on sale the card must link
sign-up. No discount, yearly price, tax line or other number until the owner has set it and the code
enforces it.

**Comparison pages**: `vs/<slug>/` and `tr/vs/<slug>/`, one per product, and their index `vs/` and
`tr/vs/` (a plain list: each product's name as a link and Dozo's one-sentence `pitch` against it; no
cards or logos).
The home page links only the index, from one link under the plans ("Compare with other products"); each
comparison links the others and the index. They
are written from one file, `vs/data.json`, by `vs/build.mjs` (plain Node, no dependency), which also
writes that link in both languages and the sitemap block (index first) between their marker
comments. The output is committed, so the deploy has no build step: edit the data, run
`node dozo/landing/vs/build.mjs` in the Node image, commit both. Nginx serves `vs/index.html` for
`/vs/` through its `index` directive; the config is unchanged.

A page wears the home page's identity (`body.home`, its type scale, grid and scenes; its own rules are
the `.vsp` block at the end of `landing.css`): "Dozo vs X" over a soft 比較 with the dragon's head
(`dragon-head.svg`) beside it, Dozo's `pitch` against X and, under it as a quiet line, X's neutral
`summary`; "Why Dozo" beside the Dozo scene; the table, Dozo's column brought forward (brighter text on
a faint wash, the other column muted); the date, sources, the report address and the trademark line;
the other comparisons, one Download button and the self-host link. There is no "when X fits better"
section: a comparison page says why Dozo is the right choice, and stays honest through the table, which
keeps every row, and the sources. The scene is two of the home page's "It asks first" cards (Hana's, answered with
the seal and the card's own words for it, and Yuki's, still asking), read from the home page of the
same language at build time, so its markup has one copy; it is a still frame, with no buttons and no
`landing.js`. A change to those cards makes the comparison pages stale until they are rebuilt.

Each product has, in both languages, `pitch` (one sentence: what Dozo offers against this product),
`why` (three reasons, each a `title` and a `text`) and `order` (its row keys, the one where Dozo is
strongest first; the table follows it). A reason is a real Dozo strength and, beside it, the product's
own verified row on the same point: it names those row keys in `rows` (empty when it says nothing about
the product) and in `dozo` the file and the published words its Dozo claim rests on (the home page or a
README). About the other product it only says again what those rows say: no new fact, no judgement, and
where the product has no row on a point, nothing about it, not even "X lacks it"; only "Dozo has it".
About Dozo it claims only what the home page or the READMEs publish (the cloud computer is "on Premium
or your own server"), with no superlatives. The Dozo column leads with the strength and, where Dozo is
the weaker side, says the true best framing. `dozo/e2e/landing-vs.test.mjs`
fails when the output is stale, when a reason names a row the product does not have or quotes words Dozo
does not publish, when a page has a "fits better" section or a short answer, when
a row has no source on the product's own pages listed on its page, when a product has fewer than four
such rows, and when `checked` is more than 180 days old: re-verify every row on the live pages or remove
the product. A row says only what the product's own pages say, in our words, without judgement; a row
that cannot be sourced there is left out, and a price row needs a published figure. The Dozo column is
one copy in the data. Whether a reason adds nothing to its rows is a reading, not a check: review it
with the rows side by side, and ask whether someone reading it would pick Dozo or the other product. `deploy.sh site` publishes the whole directory, so `vs/data.json`, `vs/build.mjs`
and `dragon.mjs` are served too; none holds anything private. The local-model panel is gone because
the catalog is empty (`dozo/README.md`, "Status and known limits"); bring it back when models are
listed.

The page claims only what ships.

# Dozo design references

Approved static mockups (plain HTML, CSS and one script, no build). They are the
visual source of truth for the Dozo layer; upstream's `.gitignore` ignores the repo-root
`design/` folder, so they live here where they are tracked.

## Open them

Serve this folder with any static server (for example `python3 -m http.server`)
and open a page. The pages are fixed at 1440x900.
- `bots.html`: bot list and the six avatars at 28, 36 and 72 px
- `chat.html`: a chat with a working bot, approval ask and composer
- `chat-v2.html`: proposal for a calmer chat window (tone instead of lines, bot panel open; add
  `?panel=closed` to start with it closed). Approved as the direction on 2026-11-20. Its menus
  (account, bot row with submenus, create, model, bot panel, message) and the New bot and Delete
  dialogs open from the page; all menus share one surface
- `settings-v2.html`: the settings window over chat-v2 (`?section=general|approvals|usage`, the three
  sections filled in). Proposal, not in the app: the 14 sections are grouped under Account, Bots and
  App, where the app shows one flat list
- `signin-v2.html`: email-first sign-in proposal: email, then a six-digit code (000000 is the wrong
  code here), with a password as the way round; one flow for new and returning addresses
- `apps-v2.html`: the Integrations window over chat-v2 ("Connect apps" opens it); app marks are
  initials and the app names are placeholders
- `computer.html`: the bot's computer view
- `island.html`: proposal for a small macOS status surface at the notch (working, waiting for
  approval, done); not in the app
- `logos.html`: logo and wordmark studies
- add `?theme=light` to any page for the light theme (dark is the default)
- the v2 pages also take `?theme=system|sumi|yoru|hoji|washi|matcha|kasumi` (six proposed named
  themes in `themes-v2.css`: Sumi, Yoru and Hoji dark, Washi, Matcha and Kasumi light) and
  `?bubble=neutral` (your bubble and the send button in a neutral tone); Settings > Appearance and
  Message color switch them live

## Decisions they fix

- Palette: the variables at the top of `dozo.css` (neutral surfaces, one blue accent that the
  product no longer uses: the main button is ink, see `dozo/theme/README.md`,
  one red seal dot, six bot identity colours), dark and light.
- Pill controls: buttons and sidebar rows are fully rounded (999px), 38 px tall.
- Six avatar characters, siblings of the logo mark: Sora, Kumo, Hana, Taro, Yuki, Mochi. No tile:
  the head stands on the page in the text colour (light on dark, dark on light), a soft blob with
  the mark's tilted visor cut out of it and two eyes in the same ink. Each wears one accessory,
  the only place its identity colour shows: Sora a kasa hat, Kumo kitsune ears, Hana a bun with a
  kanzashi pin, Taro a hachimaki, Yuki the ears of a snow rabbit, Mochi the tanuki's leaf.
- Motion: eyes follow the pointer (clamped, eased), random blinking; working bots bob
  and pulse the accessory, waiting bots pulse for attention, idle bots sleep until hovered;
  a small hop on hover; all of it off under `prefers-reduced-motion`.
- Seigaiha sidebar pattern: faint concentric-wave scales behind the wordmark, fading out
  downward (`.wag` in `dozo.js` and `dozo.css`).
- The landing page's red dragon and seal, level B of the Ryu mockups (approved 2026-11-29): red
  only for a real approval and for the dragon, the brand's one red. The 承認 seal replaces the tick
  on an approval card allowed once, always or for this run, pressed once when allowed; never on a
  refusal, a question or an expired card. The dragon is in two places only: its head beside the
  sign-in logo (comes in once per page load, eyes on the first field, then on the pointer),
  asleep behind a chat with no messages yet, and its head alone in the whole-page wait. Nowhere else: not in a chat with messages,
  the bot list, a computer, the computers wall, share pages, settings or billing, and not on the
  phone. The mockups' 設定 in settings is left out. The dragon's visor is its own night-blue band
  (#1F2A44) with cream eyes (#F4F3F0), the same in every theme, as on the landing page: a special
  agent, apart from the bots (eyes on the band 12.9:1, `dozo-auth-dragon.test.tsx`). Approved
  additions (2026-11-29): left alone, the empty chat's sleeper drifts one calm round now and then;
  the whole-page wait shows the dragon's head instead of the spinner, except on share pages.

The React port of the avatars is `packages/ui-web/src/dozo-avatar.tsx`; the art and palette it
draws are data in `packages/core/src/dozo-avatar-art.ts`. `dozo-bot-avatar.tsx` puts it in place of
upstream's avatar components, and `dozo-shell.css` carries the chat window of `chat-v2.html` (tone steps, rows, pattern, wordmark,
bubbles, cards, composer, bot panel).

## Where the app still differs

The chat window follows `chat-v2.html` since 2026-11-20 (dark and light, compared at 1440 x 900).
What needs upstream's structure changed is left as it is:

- Sidebar: Activity and Minimize stay in the header, shown while the pointer is over it or focus
  is in it; a space heading ("Personal") stands above the rows; no "⋯" button on a row (its menu
  opens on right-click); a row's avatar is drawn at 40 px over a 38 px slot.
- Chat: the name pill floats over the thread, which scrolls under it; a table stays inside the
  bot's bubble and keeps upstream's tools, row numbers and row count; a file card keeps its
  tinted icon box; the send button is dimmed until there is text; the microphone shows only once
  voice is set up.
- Bot panel: upstream's sections and their order (Computer, Routines, Skills, Settings), no tabs.
- Settings, menus, dialogs and Integrations follow `settings-v2.html`, `chat-v2.html` and
  `apps-v2.html` (`dozo-overlays.css`). Still different: the named themes' accent colour
  (switches, unread dot, bars) is not ported, as the product stays monochrome; a dialog's destructive button is the
  red word on a quiet pill, not a red fill; Integrations keeps upstream's catalog, header buttons
  and sections. Sign-in (`signin-v2.html`) is not ported yet.
- Computer (`computer.html`): the bot's screen opens over the whole window with one title row,
  not beside the chat; no Screen, Files and Terminal tabs; "Take control" is an outline pill.
- A bot's character comes from its shape or colour (`dozoCharacterForLook`), not its name.
- Avatar editor (no mockup): upstream's icon-set switch and colour row are still there. Both
  sets draw the same characters, and a colour only picks the character while no shape is chosen.


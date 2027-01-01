import type { Locator, Page } from "@playwright/test";
import { expect, outDirFile, readWorld, rpc, test, UPSTREAM_AVATAR_ART } from "./fixtures";
import {
  dismiss,
  gotoStable,
  openAccountMenu,
  openBot,
  openBotSettings,
  openCommandPalette,
  openCreateMenu,
  openUserSettings,
} from "./ui";

// The Dozo look on the screens the design mockups cover (dozo/design, the chat window from
// chat-v2.html), in both themes. Each check
// reads a hook the fork's stylesheet or avatar wrapper relies on (a data attribute or a class of
// upstream's), so an upstream merge that renames one fails here instead of silently dropping the look.

const INNER = '[data-slot="sidebar-inner"]';
const HEADER = `${INNER} > .app-drag:first-child`;
const ROW = "[data-roster-bot-id]";
const CLEAR = "rgba(0, 0, 0, 0)";

/** A computed style value of the first match, or of one of its pseudo-elements. */
function styleOf(page: Page, selector: string, property: string, pseudo?: string) {
  return page.evaluate(
    ([sel, prop, pse]) => {
      const element = document.querySelector(sel as string);
      if (!element) throw new Error(`no element matches ${sel}`);
      return getComputedStyle(element, pse ?? undefined).getPropertyValue(prop as string);
    },
    [selector, property, pseudo ?? null],
  );
}

/** A theme token as the browser resolves it to a computed colour. */
function tokenColor(page: Page, token: string) {
  return page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);
}

test("the theme file is loaded and follows the chosen appearance", async ({ page, theme }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const response = await page.request.get("/instance-theme.css");
  expect(response.ok(), `instance theme answered ${response.status()}`).toBe(true);
  const block = (await response.text()).match(
    new RegExp(`html\\[data-theme="${theme}"\\] \\{([^}]*)\\}`),
  )?.[1];
  const declared = block?.match(/--background: (#[0-9a-f]+);/i)?.[1];
  expect(declared, `the theme sets no ${theme} background`).toBeTruthy();
  const applied = (await styleOf(page, "html", "--background")).trim();
  expect(applied.toLowerCase()).toBe(declared?.toLowerCase());
});

test("the sidebar shows Dozo characters in two-line rows under the wordmark and the pattern", async ({
  page,
}) => {
  const world = readWorld();
  await openBot(page, world.chiefId, "Dozo");
  const rows = page.locator(ROW);
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator(`${ROW} > .dozo-avatar`)).toHaveCount(await rows.count());
  await expect(page.locator(UPSTREAM_AVATAR_ART)).toHaveCount(0);

  // Two-line rows (name, then the last message) with the large avatar, softly rounded; buttons
  // stay fully rounded.
  await expect(page.locator(`${ROW} [data-roster-preview]`).first()).toBeVisible();
  expect(await styleOf(page, ROW, "border-radius")).toBe("12px");
  expect(await styleOf(page, `${ROW} > .dozo-avatar`, "width")).toBe("38px");
  expect(await styleOf(page, `${ROW} > .dozo-avatar`, "scale")).not.toBe("none");
  expect(await styleOf(page, `${INNER} [data-slot="button"]`, "border-radius")).toBe("999px");
  expect(await styleOf(page, '[data-testid="create-menu-trigger"]', "width")).toBe("40px");

  // The wordmark with its seal dot starts the header (a browser draws no window controls), and
  // the wave pattern lies behind the top of the sidebar.
  expect((await page.getByTestId("bots-sidebar").boundingBox())?.width).toBe(288);
  await expect(page.locator(`${HEADER} div[aria-hidden="true"]`)).toHaveCount(0);
  expect(await styleOf(page, HEADER, "content", "::before")).toBe('"dozo"');
  expect(await styleOf(page, HEADER, "background-image", "::before")).toContain("radial-gradient");
  expect(await styleOf(page, INNER, "mask-image", "::before")).toContain("data:image/svg+xml");
  expect(await styleOf(page, INNER, "opacity", "::before")).toBe("1");

  // The open chat's row is one tone lighter than the sidebar; the others are not filled.
  const open = `${ROW}[aria-current="page"]`;
  await expect(page.locator(open)).toHaveCount(1);
  const sidebar = await styleOf(page, INNER, "background-color");
  const on = await styleOf(page, open, "background-color");
  expect(on).not.toBe(CLEAR);
  expect(on).not.toBe(sidebar);
  expect(await styleOf(page, `${ROW}:not([aria-current])`, "background-color")).toBe(CLEAR);
  expect(await styleOf(page, `${open} > .dozo-avatar`, "content", "::before")).toBe("none");
});

test("a bot's extra chats sit under its row, lined up with its name, in the rows' own tones", async ({
  page,
  theme,
}) => {
  const world = readWorld();
  await openBot(page, world.chiefId, "Dozo");
  const { chat } = await rpc<{ chat: { id: string } }>(page, "dozoChats/create", {
    botId: world.chiefId,
    name: "Look",
  });
  try {
    await gotoStable(page, `/app/${world.chiefId}?chat=${chat.id}`);
    const extra = `[data-dozo-bot-chat="${chat.id}"]`;
    await expect(page.locator(extra)).toHaveAttribute("aria-current", "page");
    // The bot's row is not the open chat now; the extra chat's row is, in the open row's tone.
    await expect(page.locator(`${ROW}[aria-current="page"]`)).toHaveCount(0);
    const sidebar = await styleOf(page, INNER, "background-color");
    const on = await styleOf(page, extra, "background-color");
    expect(on).not.toBe(CLEAR);
    expect(on).not.toBe(sidebar);
    expect(await styleOf(page, extra, "border-radius")).toBe("10px");
    // Its name starts where the bot's name starts.
    const starts = await page.evaluate(
      ([bot, row]) =>
        [
          document.querySelector(`[data-roster-bot-id="${bot}"] [data-roster-bot-name]`),
          document.querySelector(`${row} [data-dozo-bot-chat-name]`),
        ].map((element) => Math.round(element?.getBoundingClientRect().left ?? -1)),
      [world.chiefId, extra],
    );
    expect(starts[1]).toBe(starts[0]);
    await page
      .getByTestId("bots-sidebar")
      .screenshot({ path: outDirFile(`bot-chats-${theme}.png`) });
  } finally {
    await rpc(page, "dozoChats/archive", { chatId: chat.id, archived: true });
  }
});

test("the collapsed sidebar stacks its two equal buttons above the bots, without overlap", async ({
  page,
}) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const header = page.locator(HEADER);
  await header.hover();
  await page.getByTestId("minimize-bots-sidebar").click();
  const restore = page.getByTestId("restore-bots-sidebar");
  await expect(restore).toBeVisible();
  try {
    // At rest: the pointer is over the thread, not the strip.
    await page.mouse.move(900, 450);
    const sidebar = page.getByTestId("bots-sidebar");
    await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(72);
    const strip = await sidebar.boundingBox();
    // Search and Activity live in the open sidebar only.
    const buttons = [restore, page.getByTestId("create-menu-trigger")];
    const boxes = await Promise.all(buttons.map((button) => button.boundingBox()));
    const centres = new Set(boxes.map((box) => (box?.x ?? 0) + (box?.width ?? 0) / 2));
    expect([...centres], `both centred in the strip: ${JSON.stringify(boxes)}`).toEqual([
      (strip?.x ?? 0) + 36,
    ]);
    const sizes = new Set(boxes.map((box) => `${box?.width}x${box?.height}`));
    expect([...sizes]).toHaveLength(1);
    const gaps = new Set(
      boxes.slice(1).map((box, i) => Math.round((box?.y ?? 0) - ((boxes[i]?.y ?? 0) + 40))),
    );
    expect(gaps.size).toBe(1);

    // The bots start below the last button, with room between, and centred in the strip.
    const create = boxes[1];
    const first = await page.locator(ROW).first().boundingBox();
    expect(first?.y ?? 0).toBeGreaterThan((create?.y ?? 0) + (create?.height ?? 0));
    expect((first?.x ?? 0) + (first?.width ?? 0) / 2).toBe((strip?.x ?? 0) + 36);

    // The open chat's avatar stands on a lighter round surface; the wave pattern is not cut.
    const open = `${ROW}[aria-current="page"]`;
    expect(await styleOf(page, open, "background-color")).not.toBe(
      await styleOf(page, INNER, "background-color"),
    );
    expect(await styleOf(page, open, "border-radius")).toBe("50%");
    expect(await styleOf(page, INNER, "opacity", "::before")).toBe("0");
  } finally {
    await restore.click();
    await expect(page.getByTestId("minimize-bots-sidebar")).toBeAttached();
  }
});

test("the chat is a narrow column of tonal bubbles with a one-pill composer in the bot's colour", async ({
  page,
}) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const bubble = page.getByTestId("message-bot-bubble").first();
  await expect(bubble).toBeVisible();
  expect(await bubble.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(CLEAR);
  await expect(bubble).toHaveCSS("border-radius", "18px");
  await expect(bubble).toHaveCSS("padding-left", "14px");
  const bar = page.getByTestId("composer-bar");
  await expect(bar).toHaveCSS("border-radius", "22px");
  await expect(bar).toHaveCSS("border-top-width", "0px");
  const column = (await bar.boundingBox())?.width ?? 0;
  expect(column).toBeGreaterThan(400);
  expect(column).toBeLessThanOrEqual(680);
  // What scrolls under the floating name pill fades out at the column's top edge.
  expect(await styleOf(page, '[data-testid="transcript"]', "mask-image")).toContain(
    "linear-gradient",
  );
  expect(await styleOf(page, '[data-testid="transcript"]', "padding-left")).toBe(
    await styleOf(page, 'fieldset:has(> [data-testid="composer-bar"])', "padding-left"),
  );

  // The send button wears the bot's identity colour, one value per theme, as your bubbles do.
  const draft = page.getByRole("combobox", { name: "Message Dozo" });
  await draft.fill("hello");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeEnabled();
  expect(await send.getAttribute("class")).toContain("bg-chat-user");
  await draft.fill("");
});

test("the chat header and the bot panel show the bot's character", async ({ page }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const trigger = page.getByTestId("bot-settings-trigger");
  await expect(trigger.locator(".dozo-avatar")).toBeVisible();
  await expect(trigger).toHaveCSS("height", "39px");
  expect(await styleOf(page, '[data-testid="bot-settings-trigger"]', "content", "::after")).toBe(
    '""',
  );
  await trigger.click();
  const profile = page.getByTestId("bot-profile-header");
  await expect(profile.locator(".dozo-avatar").first()).toBeVisible();
  await expect(page.locator(UPSTREAM_AVATAR_ART)).toHaveCount(0);
  // The panel stands on the sidebar's tone.
  await expect(page.getByTestId("side-panel")).toHaveCSS(
    "background-color",
    await tokenColor(page, "--sidebar"),
  );
});

test("the colour picked for a new bot is the one its preview, its row and its chat wear", async ({
  page,
  theme,
}) => {
  const tile = (avatar: Locator) =>
    avatar.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--dozo-tile"));
  const wanted = (hex: string) =>
    hex.toLowerCase() === "#ffffff" ? "var(--dozo-body)" : hex.toLowerCase();
  await openBot(page, readWorld().chiefId, "Dozo");
  await page
    .getByTestId("create-menu-trigger")
    .or(page.getByRole("button", { name: "Create" }))
    .first()
    .click();
  await page.getByTestId("create-new-bot").click();
  const dialog = page.getByTestId("create-bot-dialog");
  const preview = dialog.locator(".dozo-avatar").first();
  const swatches = dialog.locator('button[aria-pressed][style*="background-color"]');
  await expect(swatches).toHaveCount(11);
  const hexes = await swatches.evaluateAll((all) =>
    all.map((el) => {
      const rgb = (el as HTMLElement).style.backgroundColor.match(/\d+/g) ?? [];
      return `#${rgb.map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;
    }),
  );
  for (const [index, hex] of hexes.entries()) {
    await swatches.nth(index).click();
    await expect.poll(() => tile(preview)).toBe(wanted(hex));
    await dialog.screenshot({ path: outDirFile(`new-bot-${theme}-${hex.slice(1)}.png`) });
  }
  const picked = hexes[9] ?? "";
  await swatches.nth(9).click();
  const name = `Hue ${Math.random().toString(36).slice(2, 7)}`;
  await dialog.getByPlaceholder("Name your Bot").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByPlaceholder(`Message ${name}`)).toBeVisible();
  const botId = new URL(page.url()).pathname.split("/").filter(Boolean).at(-1) as string;
  try {
    for (const reload of [false, true]) {
      if (reload) await openBot(page, botId, name);
      await expect
        .poll(() =>
          tile(page.locator(`${ROW}[data-roster-bot-id="${botId}"] .dozo-avatar`).first()),
        )
        .toBe(wanted(picked));
      await expect
        .poll(() => tile(page.getByTestId("bot-settings-trigger").locator(".dozo-avatar")))
        .toBe(wanted(picked));
    }
    const draft = page.getByRole("combobox", { name: `Message ${name}` });
    await draft.fill("hello");
    expect(
      await page.getByRole("button", { name: "Send", exact: true }).getAttribute("style"),
    ).toMatch(/--chat-user: #[0-9a-f]{6};/);
    await draft.fill("");
  } finally {
    await rpc(page, "bots/remove", { botId, deleteMemories: true });
  }
});

test("a chat with no messages yet has the dragon asleep behind it, gone with the first message", async ({
  page,
  theme,
}) => {
  const name = `Quiet ${Math.random().toString(36).slice(2, 7)}`;
  const bot = await rpc<{ id: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: "team",
  });
  try {
    await openBot(page, bot.id, name);
    // A new bot greets first, so its main chat has a message; a new chat beside it has none.
    await expect(page.getByTestId("message-bot-bubble").first()).toBeVisible({ timeout: 60_000 });
    const dragon = page.locator(".dozo-dragon-asleep");
    await expect(dragon).toHaveCount(0);
    await page.locator(`[data-roster-bot-id="${bot.id}"]`).click({ button: "right" });
    const menu = page.locator('[data-slot="context-menu-content"]').first();
    await menu.getByRole("menuitem", { name: "New chat" }).click();
    await expect(page).toHaveURL(/\?chat=/);
    await expect(dragon).toBeVisible();
    await expect(dragon).toHaveAttribute("aria-hidden", "true");
    const art = dragon.locator("img");
    await expect
      .poll(() => art.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
      .toBeGreaterThan(0);
    // Seen at a glance once it has faded in, half a second after the chat shows, yet quieter than text.
    await expect
      .poll(() => dragon.evaluate((node) => Number(getComputedStyle(node).opacity)))
      .toBeGreaterThan(0.18);
    expect(await dragon.evaluate((node) => Number(getComputedStyle(node).opacity))).toBeLessThan(
      0.45,
    );
    // Its visor is the dragon's own night-blue band, whatever the theme.
    expect(await dragon.locator(".dd-band").evaluate((band) => getComputedStyle(band).fill)).toBe(
      "rgb(31, 42, 68)",
    );
    const box = await art.boundingBox();
    expect(box?.width).toBeGreaterThan(400);
    await page.screenshot({ path: outDirFile(`empty-chat-${theme}.png`) });
    // Left alone, it wakes and drifts about for a round.
    await expect(dragon).toHaveAttribute("data-roam", "true", { timeout: 15_000 });
    const where = async () => {
      const at = await dragon.locator(".dd-art").boundingBox();
      return at ? `${Math.round(at.x)},${Math.round(at.y)}` : "";
    };
    const before = await where();
    for (const frame of [1, 2, 3]) {
      await page.waitForTimeout(3_000);
      if (theme === "dark")
        await page.screenshot({ path: outDirFile(`roam-${theme}-${frame}.png`) });
    }
    expect(await where()).not.toBe(before);
    // Typing puts it away at once; an emptied composer brings it back.
    const composer = page.getByRole("combobox", { name: `Message ${name}` });
    await composer.fill("H");
    await expect(dragon).toHaveCount(0);
    await composer.fill("");
    await expect(dragon).toHaveCount(1);
    await composer.fill("Hello");
    await composer.press("Enter");
    await expect(dragon).toHaveCount(0);
  } finally {
    await rpc(page, "bots/remove", { botId: bot.id, deleteMemories: true });
  }
});

test("a chat whose history is still on its way never shows the empty chat's dragon", async ({
  page,
}) => {
  const world = readWorld();
  // Switching to a bot asks for its chat (threads.get); the first chat of a fresh page comes with
  // the page's bootstrap instead, so the held chat is the second one opened. Scout has messages.
  let held = 0;
  await page.route("**/rpc/threads/get**", async (route) => {
    held += 1;
    await page.waitForTimeout(2_500);
    await route.continue();
  });
  await openBot(page, world.chiefId, "Dozo");
  await page.locator(`[data-roster-bot-id="${world.scoutId}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/app/${world.scoutId}`));
  const dragon = page.locator(".dozo-dragon-asleep");
  await expect.poll(() => held, { timeout: 10_000 }).toBeGreaterThan(0);
  for (let i = 0; i < 8; i++) {
    expect(await dragon.count()).toBe(0);
    await page.waitForTimeout(250);
  }
  await expect(page.getByTestId("message-bot-bubble").first()).toBeVisible({ timeout: 20_000 });
  expect(await dragon.count()).toBe(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("with reduced motion the empty chat's dragon stays asleep where it lies", async ({
  page,
  theme,
}) => {
  test.skip(theme !== "dark", "one theme is enough for where it lies");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const name = `Still ${Math.random().toString(36).slice(2, 7)}`;
  const bot = await rpc<{ id: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: "team",
  });
  try {
    await openBot(page, bot.id, name);
    await expect(page.getByTestId("message-bot-bubble").first()).toBeVisible({ timeout: 60_000 });
    await page.locator(`[data-roster-bot-id="${bot.id}"]`).click({ button: "right" });
    const menu = page.locator('[data-slot="context-menu-content"]').first();
    await menu.getByRole("menuitem", { name: "New chat" }).click();
    const art = page.locator(".dozo-dragon-asleep .dd-art");
    await expect(art).toBeVisible();
    const before = await art.boundingBox();
    await page.waitForTimeout(10_000);
    await expect(page.locator(".dozo-dragon-asleep[data-roam]")).toHaveCount(0);
    expect(await art.boundingBox()).toEqual(before);
  } finally {
    await rpc(page, "bots/remove", { botId: bot.id, deleteMemories: true });
  }
});

test("the whole-page wait shows the dragon's head, its eyes cream on its night-blue band", async ({
  page,
  theme,
}) => {
  // The session check held back, so the app's own wait stays on screen.
  await page.route("**/api/auth/get-session**", async (route) => {
    await page.waitForTimeout(4_000);
    await route.continue();
  });
  await page.goto("/app", { waitUntil: "commit" });
  // Until the app paints, the boot shell is the wait; after 0.4 s the head shows in its middle.
  const mark = page.locator("#dozo-boot > svg");
  await expect(mark).toBeVisible();
  await expect.poll(() => mark.evaluate((node) => Number(getComputedStyle(node).opacity))).toBe(1);
  const fill = (selector: string) =>
    mark
      .locator(selector)
      .first()
      .evaluate((node) => getComputedStyle(node).fill);
  expect(await fill("g > circle")).toBe("rgb(244, 243, 240)");
  expect(await fill("path:nth-child(3)")).toBe("rgb(31, 42, 68)");
  await page.screenshot({ path: outDirFile(`loading-${theme}.png`) });
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("tables, files and questions in the thread share the card surface", async ({ page }) => {
  // A bot of its own: the question it asks leaves it waiting, which no other check should see.
  const name = `Cards ${Math.random().toString(36).slice(2, 7)}`;
  const bot = await rpc<{ id: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: "team",
  });
  try {
    await openBot(page, bot.id, name);
    const composer = page.getByRole("combobox", { name: `Message ${name}` });
    const card = await tokenColor(page, "--card");
    await composer.fill("Open tickets [e2e-table]");
    await composer.press("Enter");
    const table = page.getByTestId("table-card").first();
    await expect(table).toBeVisible({ timeout: 60_000 });
    await expect(table).toHaveCSS("background-color", card);
    await expect(table).toHaveCSS("border-radius", "20px");
    await expect(table).toHaveCSS("border-top-width", "0px");

    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: "list.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("topic,open\nBilling,3\n"),
      });
    await composer.fill("The list");
    await composer.press("Enter");
    const file = page.getByRole("button", { name: "Preview list.csv" }).locator("..");
    await expect(file).toBeVisible({ timeout: 30_000 });
    await expect(file).toHaveCSS("background-color", card);
    await expect(file).toHaveCSS("border-radius", "22px");
    await expect(page.getByRole("button", { name: "Download list.csv" })).toHaveCSS(
      "border-left-width",
      "0px",
    );

    const args = Buffer.from(
      JSON.stringify({
        question: "Which replies should I include?",
        options: ["Yes", "Not now"],
        multiSelect: true,
      }),
    ).toString("base64");
    await composer.fill(`Ask me [e2e-tool:ask_user b64:${args}]`);
    await composer.press("Enter");
    const question = page.getByTestId("question-card");
    await expect(question).toBeVisible({ timeout: 60_000 });
    await expect(question).toHaveCSS("background-color", card);
    const choice = question.getByRole("button", { name: "Not now" });
    await expect(choice).toHaveCSS("border-radius", "14px");
    expect(await choice.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(CLEAR);
    await expect(choice.locator("span[aria-hidden]").first()).toBeHidden();

    // Hover and selection share a background. Only the selected answer gets a check.
    const hasCheck = () =>
      choice.evaluate((el) => {
        const mark = getComputedStyle(el, "::after");
        return mark.content !== "none" && mark.visibility === "visible";
      });
    await choice.hover();
    expect(await hasCheck()).toBe(false);
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    expect(await hasCheck()).toBe(true);
    await choice.press("Space");
    await expect(choice).toHaveAttribute("aria-pressed", "false");
    expect(await hasCheck()).toBe(false);
  } finally {
    await rpc(page, "bots/remove", { botId: bot.id, deleteMemories: true });
  }
});

test("settings sit on one tonal sheet with the nav in three groups", async ({ page }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const settings = await openUserSettings(page);
  await expect(settings).toHaveCSS("border-radius", "14px");
  await expect(settings).toHaveCSS("background-color", await tokenColor(page, "--background"));
  const groups = settings.locator("[data-dozo-settings-group]");
  expect(await groups.count()).toBeGreaterThanOrEqual(2);
  await expect(settings.getByRole("group", { name: "Account" })).toContainText("General");
  await expect(settings.getByRole("group", { name: "Bots" })).toContainText("Models");
  const current = settings.getByTestId("settings-nav-general");
  await expect(current).toHaveAttribute("aria-current", "page");
  expect(await current.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(CLEAR);
  await expect(settings.getByTestId("settings-nav")).toHaveCSS("border-right-width", "0px");
  await expect(settings.getByTestId("settings-header")).toHaveCSS("border-bottom-width", "0px");
  const group = settings.locator("section > .divide-y.border").first();
  await expect(group).toHaveCSS("border-top-width", "0px");
  await expect(group).toHaveCSS("border-radius", "14px");
});

test("menus share one surface and a destructive item is a red word", async ({ page }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const popover = await tokenColor(page, "--popover");
  const account = await openAccountMenu(page);
  await expect(account).toHaveCSS("border-radius", "16px");
  await expect(account).toHaveCSS("background-color", popover);
  // The edge is an outline, drawn over the content; the separator is a half-pixel line in a whole-pixel box.
  await expect(account).toHaveCSS("outline-style", "solid");
  const separator = account.locator("> .border-t").first();
  expect(await separator.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(
    await tokenColor(page, "--dozo-wash-strong"),
  );
  await page.keyboard.press("Escape");

  await page.locator(`${ROW}[aria-current="page"]`).click({ button: "right" });
  const menu = page.locator('[data-slot="context-menu-content"]').first();
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("border-radius", "16px");
  await expect(menu).toHaveCSS("background-color", popover);
  const remove = menu.locator('[data-variant="destructive"]').first();
  await remove.hover();
  // Washed like any item where the pointer is, never a red panel; the word is the red.
  await expect(remove).toHaveCSS("background-color", await tokenColor(page, "--dozo-wash"));
  await expect(remove).toHaveCSS("color", await tokenColor(page, "--dozo-danger-text"));
  await expect(
    menu.locator('[data-slot="context-menu-item"] > svg:first-child').first(),
  ).toBeHidden();
  await page.keyboard.press("Escape");

  // Reached by keyboard, an item gets a stronger wash and an inner ring, not just the hover wash.
  await page.locator(`${ROW}[aria-current="page"]`).click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const keyed = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const cs = getComputedStyle(el);
    return { slot: el.dataset.slot ?? "", bg: cs.backgroundColor, ring: cs.boxShadow };
  });
  expect(keyed.slot).toMatch(/^context-menu-(item|sub-trigger)$/);
  expect(keyed.bg).toBe(await tokenColor(page, "--dozo-wash-strong"));
  expect(keyed.ring).toContain("inset");

  // The delete confirmation: one tonal sheet, footer without a line; cancelled, nothing deleted.
  await remove.click();
  const dialog = page.locator('[data-slot="alert-dialog-content"]');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("border-radius", "14px");
  await expect(dialog).toHaveCSS("box-shadow", "none");
  await expect(dialog.locator('[data-slot="alert-dialog-footer"]')).toHaveCSS(
    "border-top-width",
    "0px",
  );
  // The destructive button is the red word (a check on the computed colour, not on a class).
  const confirm = dialog.locator('[data-slot="alert-dialog-action"]').last();
  await expect(confirm).toHaveCSS("color", await tokenColor(page, "--dozo-danger-text"));
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  // Cancelled: the bot is still there.
  await expect(page.locator(`${ROW}[data-roster-bot-id="${readWorld().chiefId}"]`)).toHaveCount(1);
  expect(
    (await rpc<{ id: string }[]>(page, "bots/list", {})).some(
      (bot) => bot.id === readWorld().chiefId,
    ),
  ).toBe(true);
});

/** What a floating surface's scrollbar does: whether the content fits and whether a bar takes room. */
function scrollState(surface: Locator) {
  return surface.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      fits: el.scrollHeight <= el.clientHeight,
      barWidth: (el as HTMLElement).offsetWidth - el.clientWidth,
      overflowY: cs.overflowY,
      scrollbarWidth: cs.scrollbarWidth,
      scrollbarColor: cs.scrollbarColor,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      layoutHeight: Number.parseFloat(cs.height),
    };
  });
}

// A retina screen lays out in half pixels: the 0.5px separators then make a menu's content a
// fraction taller than its box, which rounds up to a bar nobody needs.
test.describe("on a 2x screen", () => {
  test.use({ deviceScaleFactor: 2 });

  test("a menu or picker whose content fits shows no scrollbar, and a short window gets a thin one", async ({
    page,
    theme,
  }) => {
    await openBot(page, readWorld().chiefId, "Dozo");
    const row = page.locator(`${ROW}[aria-current="page"]`);
    const surfaces: Record<string, Locator> = {};

    // Each surface is opened, measured and closed in turn: context menu, its submenu, dropdown
    // menu, popover, select list and command palette.
    await row.click({ button: "right" });
    surfaces.context = page.locator('[data-slot="context-menu-content"]').first();
    await expect(surfaces.context).toBeVisible();
    const state: Record<string, Awaited<ReturnType<typeof scrollState>>> = {};
    state.context = await scrollState(surfaces.context);
    await surfaces.context.screenshot({ path: outDirFile(`menu-scroll-context-${theme}.png`) });
    const sub = surfaces.context.locator('[data-slot="context-menu-sub-trigger"]').first();
    await sub.hover();
    const subContent = page.locator('[data-slot="context-menu-sub-content"]').first();
    await expect(subContent).toBeVisible();
    state.submenu = await scrollState(subContent);
    await dismiss(page);
    await dismiss(page);

    await openCreateMenu(page);
    const suggestions = page.getByRole("listbox", { name: "Suggestions" });
    await expect(suggestions).toBeVisible();
    state.create = await scrollState(suggestions);
    await dismiss(page);

    const world = readWorld();
    const { chat } = await rpc<{ chat: { id: string } }>(page, "dozoChats/create", {
      botId: world.chiefId,
      name: "Scroll",
    });
    try {
      await gotoStable(page, `/app/${world.chiefId}?chat=${chat.id}`);
      await page.getByTestId("dozo-chat-switcher").click();
      const dropdown = page.locator('[data-slot="dropdown-menu-content"]').first();
      await expect(dropdown).toBeVisible();
      state.dropdown = await scrollState(dropdown);
      await dropdown.screenshot({ path: outDirFile(`menu-scroll-dropdown-${theme}.png`) });
      await dismiss(page);
    } finally {
      await rpc(page, "dozoChats/archive", { chatId: chat.id, archived: true });
    }
    await openBot(page, world.chiefId, "Dozo");

    const account = await openAccountMenu(page);
    state.popover = await scrollState(account);
    await dismiss(page);

    const settings = await openUserSettings(page);
    const select = settings.locator('[role="combobox"]:not(select)').first();
    await select.click();
    const list = page.locator('[data-slot="select-content"]').first();
    await expect(list).toBeVisible();
    state.select = await scrollState(list);
    await dismiss(page);
    await dismiss(page);

    const palette = await openCommandPalette(page);
    state.palette = await scrollState(palette.locator("[cmdk-list]").first());
    await dismiss(page);

    for (const [name, now] of Object.entries(state)) {
      // A half-pixel line (separator, border) must not make the box a fraction of a pixel tall:
      // engines round the box and its content differently, and a bar appears for the difference.
      if (now.overflowY === "auto" && now.fits) {
        expect(
          Number.isInteger(now.layoutHeight),
          `${name} is ${now.layoutHeight}px tall, a fraction of a pixel: ${JSON.stringify(now)}`,
        ).toBe(true);
      }
      if (now.fits) {
        expect(
          now.barWidth,
          `${name} reserves room for a bar it does not need: ${JSON.stringify(now)}`,
        ).toBe(0);
      }
    }

    // A window too short for the menu: it scrolls, with a thin bar in one tone on no track.
    await page.setViewportSize({ width: 1440, height: 300 });
    await row.click({ button: "right" });
    const short = page.locator('[data-slot="context-menu-content"]').first();
    await expect(short).toBeVisible();
    const cramped = await scrollState(short);
    await short.screenshot({ path: outDirFile(`menu-scroll-short-${theme}.png`) });
    expect(cramped.fits, JSON.stringify(cramped)).toBe(false);
    expect(cramped.scrollbarWidth).toBe("thin");
    expect(cramped.scrollbarColor).toContain(await tokenColor(page, "--scrollbar"));
    expect(cramped.scrollbarColor).toContain(CLEAR);
  });
});

/** Tabs until the focused element matches `selector`, at most 40 stops. */
async function tabTo(page: Page, selector: string) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, selector)) {
      return;
    }
  }
  throw new Error(`no focus stop matches ${selector}`);
}

test("keyboard focus and errors stay visible in the quiet controls", async ({ page }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const settings = await openUserSettings(page);
  const focusRing = async () =>
    page.evaluate(() => {
      const cs = getComputedStyle(document.activeElement as HTMLElement);
      return `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`;
    });
  // A field (the language picker) and a button (Edit), reached with Tab.
  // Upstream's controls transition every property, so the ring is read once it has settled.
  const ring = `solid 2px ${await tokenColor(page, "--dozo-focus")}`;
  await tabTo(page, '[data-slot="select-trigger"]');
  await expect.poll(focusRing).toBe(ring);
  await tabTo(page, '[data-slot="switch"]');
  await expect.poll(focusRing).toBe(ring);

  // A field the app marks invalid is drawn in the destructive colour.
  await settings.getByRole("button", { name: "Edit" }).first().click();
  const field = settings.locator('[data-slot="input"]').first();
  await expect(field).toBeVisible();
  await field.evaluate((el) => el.setAttribute("aria-invalid", "true"));
  expect(await field.evaluate((el) => getComputedStyle(el).boxShadow)).toContain(
    await tokenColor(page, "--destructive"),
  );
  await page.keyboard.press("Escape");
});

test("a selected option keeps the room upstream leaves for its tick", async ({ page }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  const settings = await openUserSettings(page);
  await settings.locator('[data-slot="select-trigger"]').first().click();
  const item = page.locator('[data-slot="select-item"][data-selected]').first();
  await expect(item).toBeVisible();
  await expect(item).toHaveCSS("padding-right", "32px");
  const boxes = await item.evaluate((el) => {
    const tick = el.querySelector("span.absolute")?.getBoundingClientRect();
    const words = [...el.querySelectorAll("*"), el]
      .flatMap((node) => [...node.childNodes])
      .find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
    const range = document.createRange();
    if (words) range.selectNodeContents(words);
    const text = range.getBoundingClientRect();
    return { textEnd: text.right, tickStart: tick?.left ?? Number.POSITIVE_INFINITY };
  });
  expect(boxes.textEnd).toBeLessThanOrEqual(boxes.tickStart);
  await page.keyboard.press("Escape");
});

test("full-screen dialogs and ones with their own corners keep upstream's shape", async ({
  page,
}) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  // The classes upstream gives the plan wall, a peer conversation, and a dialog with its own
  // corners, on a dialog element: none of them is turned into the 14px tonal sheet.
  const shapes = await page.evaluate(() => {
    const measure = (cls: string, slot = true) => {
      const el = document.createElement("div");
      if (slot) el.setAttribute("data-slot", "dialog-content");
      el.className = cls;
      document.body.append(el);
      const cs = getComputedStyle(el);
      const out = { radius: cs.borderTopLeftRadius, bg: cs.backgroundColor };
      el.remove();
      return out;
    };
    return {
      wall: measure("fixed inset-0 h-dvh rounded-none bg-background p-0 ring-0"),
      peer: measure("inset-0 flex h-full w-full rounded-none bg-background p-0 ring-0"),
      own: measure("rounded-2xl bg-card"),
      ownPlain: measure("rounded-2xl bg-card", false),
      plain: measure("bg-background", false),
    };
  });
  expect(shapes.wall).toEqual({ radius: "0px", bg: shapes.plain.bg });
  expect(shapes.peer).toEqual({ radius: "0px", bg: shapes.plain.bg });
  expect(shapes.own).toEqual(shapes.ownPlain);
});

test("a popover filled edge to edge keeps its edge (the model picker)", async ({ page }) => {
  await openBot(page, readWorld().chiefId, "Dozo");
  await openBotSettings(page);
  await page
    .getByTestId("side-panel")
    .getByRole("button", { name: /^Model/ })
    .first()
    .click();
  const picker = page.locator('[data-slot="popover-content"]').last();
  await expect(picker).toBeVisible();
  await expect(picker).toHaveCSS("outline-style", "solid");
  await expect(picker).toHaveCSS("outline-color", await tokenColor(page, "--dozo-menu-edge"));
  await page.keyboard.press("Escape");
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the mark above sign-in is the Dozo logo, not a bot", async ({ page }) => {
    await gotoStable(page, "/sign-in");
    const logo = page.locator("svg.dozo-logo");
    await expect(logo).toBeVisible();
    await expect(logo).toHaveAttribute("aria-label", "Dozo");
    expect((await logo.boundingBox())?.height).toBe(44);
    await expect(page.locator(".dozo-avatar")).toHaveCount(0);
    await expect(page.locator(UPSTREAM_AVATAR_ART)).toHaveCount(0);
    await expect(page.locator('[data-slot="button"]').first()).toHaveCSS("border-radius", "999px");
  });

  test("the landing page's dragon stands beside the sign-in logo, its eyes cream on its night-blue band", async ({
    page,
    theme,
  }) => {
    await gotoStable(page, "/sign-in");
    const dragon = page.locator('[data-rakazo-surface="auth"] form > .dozo-dragon-signin');
    await expect(dragon).toBeVisible();
    await expect(dragon).toHaveAttribute("aria-hidden", "true");
    const art = dragon.locator("img");
    // The drawing loaded (a missing file has no size).
    await expect
      .poll(() => art.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
      .toBeGreaterThan(0);
    // The visor is the dragon's own night-blue band and its eyes cream, the same in every theme.
    const fill = (selector: string) =>
      dragon
        .locator(selector)
        .first()
        .evaluate((node) => getComputedStyle(node).fill);
    expect(await fill(".dd-band")).toBe("rgb(31, 42, 68)");
    expect(await fill(".dd-eyes circle")).toBe("rgb(244, 243, 240)");
    // Once it has come in (a 1.2 s reveal), for the picture.
    await page.waitForTimeout(1_600);
    await page.screenshot({ path: outDirFile(`signin-${theme}.png`) });
  });

  test("the sign-in page is a narrow column of borderless fields and the one ink button", async ({
    page,
  }) => {
    const capabilities = await (await page.request.get("/api/auth/capabilities")).json();
    // Where the server mails codes the address comes first and the password is one step away;
    // without codes sign-in is upstream's password form. Both share the look.
    await gotoStable(page, capabilities.emailCode ? "/sign-in/email" : "/sign-in");
    const surface = page.locator('[data-rakazo-surface="auth"]');
    await expect(surface).toHaveCSS("background-color", await tokenColor(page, "--background"));
    expect(await styleOf(page, '[data-rakazo-surface="auth"]', "mask-image", "::before")).toContain(
      "data:image/svg+xml",
    );
    const email = page.getByPlaceholder("Your email address");
    const password = page.getByPlaceholder("Password");
    await expect(password).toBeVisible();
    for (const field of [email, password]) {
      await expect(field).toHaveCSS("height", "44px");
      await expect(field).toHaveCSS("border-radius", "12px");
      await expect(field).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    }
    // Upstream's button reads "Continue" while the password is empty (a blank password asks for a
    // code where the server has them) and "Sign in" otherwise.
    const submit = page.locator('[data-rakazo-surface="auth"] form button[type="submit"]');
    await expect(submit).toHaveCSS("height", "44px");
    await expect(submit).toHaveCSS("border-radius", "999px");
    expect((await page.locator('[data-rakazo-surface="auth"] form').boundingBox())?.width).toBe(
      380,
    );
    await expect(page.getByRole("button", { name: "Email me a code instead" })).toHaveCount(
      capabilities.emailCode ? 1 : 0,
    );
    // Keyboard focus stays visible on the quiet field.
    await email.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle),
      )
      .toBe("solid");
  });

  test("sign-in by emailed code: the address, then six boxes, one line of error", async ({
    page,
    theme,
  }) => {
    const capabilities = await (await page.request.get("/api/auth/capabilities")).json();
    test.skip(
      !capabilities.emailCode,
      "the stack sends no mail: start it with DOZO_EMAIL_EMULATOR=1",
    );
    // One code request per run, not one per theme: the stack's auth limit is small.
    test.skip(theme !== "dark", "asks the server for a code once, in the dark project");
    await gotoStable(page, "/sign-in");
    await expect(page.getByPlaceholder("Password")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Use a password instead" })).toBeVisible();
    const quiet = page.getByRole("button", { name: "Use a password instead" });
    await expect(quiet).toHaveCSS("color", await tokenColor(page, "--dozo-ink-2"));
    await page
      .getByPlaceholder("Your email address")
      .fill(`look-${Math.random().toString(36).slice(2, 8)}@example.test`);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    const box = page.getByLabel("Code", { exact: true });
    await expect(box).toHaveAttribute("autocomplete", "one-time-code");
    await expect(box).toHaveAttribute("inputmode", "numeric");
    const slot = page.locator('[data-dozo-code] [data-slot="input-otp-slot"]').first();
    await expect(slot).toHaveCSS("width", "48px");
    await expect(slot).toHaveCSS("height", "56px");
    await expect(slot).toHaveCSS("border-radius", "12px");
    await expect(page.locator('[data-dozo-code] [data-slot="input-otp-slot"]')).toHaveCount(6);
    // The focused box carries the focus ring.
    await expect(page.locator('[data-dozo-code] [data-active="true"]')).toHaveCSS(
      "outline-style",
      "solid",
    );
    await expect(page.getByRole("button", { name: /^Resend code/ })).toBeDisabled();
    await box.fill("000000");
    const error = page.getByRole("alert");
    await expect(error).toBeVisible();
    await expect(error).toHaveCSS("color", await tokenColor(page, "--dozo-danger-text"));
    await expect(page.locator("[data-dozo-code]")).toHaveCSS("animation-name", "dozo-code-shake");
  });

  test("a wrong code does not shake for someone who asked for less motion", async ({
    browser,
    theme,
  }, testInfo) => {
    test.skip(theme !== "dark", "does not depend on the project's theme");
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await gotoStable(page, "/sign-in");
    // The rule is read from the stylesheet on a stand-in element, so no code is asked for.
    const animation = await page.evaluate(() => {
      const el = document.createElement("div");
      el.setAttribute("data-dozo-code", "");
      el.setAttribute("data-missed", "true");
      document.body.append(el);
      const name = getComputedStyle(el).animationName;
      el.remove();
      return name;
    });
    expect(animation).toBe("none");
    await context.close();
  });

  test("sign-up is offered while the server takes new accounts, as it does here", async ({
    page,
  }) => {
    const capabilities = await (await page.request.get("/api/auth/capabilities")).json();
    expect(capabilities.signupsOpen).toBe(true);
    await gotoStable(page, "/sign-in");
    await expect(page.locator('a[href^="/sign-up"]')).toBeVisible();
    await page.goto("/sign-up");
    await expect(page.locator('a[href^="/sign-in"]')).toBeVisible();
    await expect(page).toHaveURL(/\/sign-up/);
  });

  test("a server that takes no new accounts shows sign-in only, at every door", async ({
    page,
  }) => {
    await page.route("**/api/auth/capabilities", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), signupsOpen: false } });
    });
    await gotoStable(page, "/sign-in");
    await expect(page.locator("svg.dozo-logo")).toBeVisible();
    await expect(page.locator('[data-dozo-signups="closed"]')).toHaveCount(1);
    await expect(page.locator('a[href^="/sign-up"]')).toBeHidden();
    for (const door of ["/sign-up", "/sign-up/email", "/"]) {
      await page.goto(door);
      await expect(page).toHaveURL(/\/sign-in/);
      await expect(page.locator('[data-dozo-signups="closed"]')).toHaveCount(1);
      await expect(page.locator('a[href^="/sign-up"]')).toBeHidden();
    }
  });

  test("a first visit with no stored choice is dark, even on a light system", async ({
    browser,
    theme,
  }, testInfo) => {
    test.skip(theme !== "light", "does not depend on the project's theme");
    // A context of its own: the suite's fixture stores an appearance before the page loads.
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      colorScheme: "light",
    });
    const page = await context.newPage();
    await gotoStable(page, "/sign-in");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("svg.dozo-logo")).toBeVisible();
    await context.close();
  });
});

import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/** Small helpers over the app's own test ids; the same ones upstream's e2e uses. */

/**
 * Navigates, retrying a navigation or a page asset that never answered. Through the docker port
 * forwarder an occasional request stalls (a document, or a script chunk that leaves the page on its
 * loading spinner); that is the path to the stack, not the app, and a second attempt gets through.
 */
export async function gotoStable(page: Page, path: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(path, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForFunction(
        () =>
          document.querySelector(
            '[data-testid="page-loading"],[data-rakazo-app-state="session-pending"]',
          ) === null,
        undefined,
        { timeout: 15_000 },
      );
      return;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

export async function openBot(page: Page, botId: string, name: string) {
  for (let attempt = 1; ; attempt++) {
    await gotoStable(page, `/app/${botId}`);
    try {
      await expect(page.getByPlaceholder(`Message ${name}`)).toBeVisible({ timeout: 12_000 });
      return;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

/** Opens the bot panel (profile, computer, routines, settings) from the header pill. */
export async function openBotPanel(page: Page) {
  const pill = page.getByTestId("bot-settings-trigger");
  const profile = page.getByTestId("bot-settings").getByTestId("bot-profile-header");
  await expect(async () => {
    if (!(await profile.isVisible())) {
      if ((await pill.getAttribute("aria-expanded")) === "true") {
        await pill.click();
        await expect(pill).toHaveAttribute("aria-expanded", "false", { timeout: 2_000 });
      }
      await pill.click();
    }
    await expect(profile).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/** Opens the bot panel and unfolds its Settings (model, switches, instructions, memory). */
export async function openBotSettings(page: Page) {
  await openBotPanel(page);
  const toggle = page.getByTestId("bot-settings-advanced").locator("button[aria-expanded]").first();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export type SettingsId =
  | "general"
  | "models"
  | "confirmations"
  | "vault"
  | "memory"
  | "voice"
  | "labs"
  | "usage"
  | "spaces"
  | "organization"
  | "wallet"
  | "messaging"
  | "computer"
  | "billing"
  | "updates";

/** Opens account Settings from the account menu, and one of its sections. */
export async function openUserSettings(page: Page, section: SettingsId = "general") {
  const settings = page.getByTestId("user-settings");
  for (let attempt = 1; ; attempt++) {
    if (!new URL(page.url()).searchParams.has("settings")) {
      await page.getByTestId("user-menu-trigger").click();
      await page
        .locator('[data-slot="popover-content"]')
        .getByRole("button", { name: "Settings", exact: true })
        .click();
    }
    try {
      await expect(settings).toBeVisible({ timeout: 10_000 });
      break;
    } catch (error) {
      if (attempt >= 3) throw error;
      await page.keyboard.press("Escape");
    }
  }
  if (section !== "general") await settings.getByTestId(`settings-nav-${section}`).click();
  await expect(settings).toHaveAttribute("data-settings-section", section);
  return settings;
}

export async function openAccountMenu(page: Page) {
  await page.getByTestId("user-menu-trigger").click();
  const menu = page.locator('[data-slot="popover-content"]');
  await expect(menu).toBeVisible();
  return menu;
}

/**
 * The page is ready for the palette's shortcut once the shell's sidebar is drawn: a page that has
 * only just loaded has no listener yet, and a key pressed then is lost, not queued.
 */
export async function openCommandPalette(page: Page) {
  await expect(page.getByTestId("user-menu-trigger")).toBeVisible();
  await page.locator("body").click({ position: { x: 700, y: 400 } });
  await page.keyboard.press("Control+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  return palette;
}

export async function openCreateMenu(page: Page) {
  await page.getByTestId("create-menu-trigger").click();
}

const POPUPS =
  '[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"],[data-slot="popover-content"],[data-slot="select-content"],[data-testid="command-palette"]';

/** Closes the topmost popup (menu, picker, small dialog) with one Escape and waits until it is gone. */
export async function dismiss(page: Page) {
  const open = page.locator(POPUPS).filter({ visible: true });
  const before = await open.count();
  await page.keyboard.press("Escape");
  if (before > 0) await expect.poll(() => open.count()).toBeLessThan(before);
}

/** Unfolds every collapsed section inside `scope`, one at a time (menus and pickers are left alone). */
export async function expandAll(scope: Locator) {
  for (let round = 0; round < 15; round++) {
    const closed = scope.locator('button[aria-expanded="false"]:not([aria-haspopup])');
    if ((await closed.count()) === 0) return;
    const section = await closed.first().elementHandle();
    if (!section) return;
    await section.scrollIntoViewIfNeeded();
    await section.click();
    // A section that re-rendered on opening is detached: it opened too.
    await expect.poll(() => section.getAttribute("aria-expanded").catch(() => "true")).toBe("true");
  }
}

/**
 * Brings the bot's computer up from its panel, however it was left: "Retry screen" after a failed
 * start, "Wake" when asleep, nothing when the preview already reports a running computer. Waits for a start to finish.
 */
export async function ensureComputerAwake(page: Page) {
  const awake = page.locator('[data-testid="computer-preview"][data-state="running"]');
  await expect(async () => {
    if (await awake.isVisible()) return;
    const retry = page.getByRole("button", { name: "Retry screen" });
    const wake = page.getByTestId("computer-preview-open").filter({ hasText: "Wake" });
    if (await retry.isVisible()) await retry.click();
    else if (await wake.isVisible()) await wake.click();
    await expect(awake).toBeVisible({ timeout: 25_000 });
  }).toPass({ timeout: 200_000 });
}

/** Opens every menu, picker and dropdown trigger inside `scope` once, so each one's options are scanned. */
export async function openEachPopup(
  page: Page,
  scope: Locator,
  scan: (label: string) => Promise<void>,
  label: string,
) {
  const triggers = scope.locator('button[aria-haspopup], [role="combobox"]:not(select)');
  const count = await triggers.count();
  for (let i = 0; i < count; i++) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const trigger = triggers.nth(i);
        if (!(await trigger.isVisible().catch(() => false))) break;
        await trigger.scrollIntoViewIfNeeded();
        await trigger.click();
        const popup = page
          .locator(
            '[role="listbox"],[role="menu"],[data-slot="popover-content"],[data-slot="select-content"]',
          )
          .last();
        // A popup can open a moment after the click; one left open covers what comes next.
        const opened = await popup.waitFor({ timeout: 3_000 }).then(
          () => true,
          () => false,
        );
        if (opened) {
          await scan(`${label}, popup ${i + 1}`);
          await dismiss(page);
        }
        break;
      } catch (error) {
        // The page re-rendered under the trigger; look it up again once (the click waits for it to settle).
        if (attempt === 2) throw error;
      }
    }
  }
}

/** Picks `option` in a dropdown built on the shared `OptionSelect`: open its trigger, click the option. */
export async function choose(page: Page, trigger: Locator, option: string | RegExp) {
  await trigger.click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
}

/**
 * The bot's screen in the open computer window is connected and drawn: watched, or with this
 * person's control. Its canvas is there before the connection is, and leaving the screen while it
 * still connects makes the viewer log an error.
 */
export async function expectBotScreen(page: Page, mode: "view" | "control") {
  await expect(
    page
      .frameLocator(`iframe[title="Bot screen"][src*="/session/${mode}/"]`)
      .locator(":root.noVNC_connected canvas")
      .first(),
  ).toBeVisible({ timeout: 90_000 });
}

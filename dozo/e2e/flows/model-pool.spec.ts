import { mkdirSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { APPEARANCE_KEY, rpc } from "../fixtures";
import { outDir } from "../scan";
import { connectModelThroughOnboarding } from "../support";
import { openBot, openUserSettings } from "../ui";
import { newAccount } from "./accounts";
import { expect, test } from "./flow";

const REPLY = "Hello from the offline Dozo test model.";
/** The model stub tells this key its quota ran out (model-stub.mjs). */
const SPENT_KEY = "e2e-spent-key";
const SWITCH = "Use the next connection when one runs out";

/** The screen with `target` scrolled into view, once it has settled. */
async function shot(page: Page, target: Locator, name: string) {
  await target.scrollIntoViewIfNeeded();
  // A switch's slide finishes; a spinner's loop never does, so only finite ones are waited for.
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished),
      ),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]),
  );
  mkdirSync(`${outDir()}/shots`, { recursive: true });
  await page.screenshot({ path: `${outDir()}/shots/model-pool--${name}.png` });
}

async function openConnection(page: Page, name: string) {
  const settings = await openUserSettings(page, "models");
  await settings.getByTestId("provider-row-name").filter({ hasText: name }).click();
  await expect(settings.getByTestId("model-provider-page")).toBeVisible();
  return settings;
}

/**
 * Two connections to one provider, the main model on the second, whose quota has run out. On by
 * default, the pool hands the run to the first connection, and the one that ran out shows when it
 * opens again. Its own account: the main model changes.
 */
test("model pool: a run moves to the next connection when one runs out", async ({
  browser,
  guard,
}) => {
  const { context, page } = await newAccount(browser, "pool");
  guard.follow(page);
  try {
    await context.addInitScript((key) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, "light");
    }, APPEARANCE_KEY);
    await connectModelThroughOnboarding(page);
    const botId = new URL(page.url()).pathname.split("/").filter(Boolean).at(-1) as string;
    await expect(page.getByText(REPLY).first()).toBeVisible({ timeout: 60_000 });
    await rpc(page, "models/connect", {
      provider: "openai-compatible",
      baseUrl: process.env.DOZO_E2E_MODEL_URL,
      apiKey: SPENT_KEY,
      label: "Second key",
      credentialId: null,
      modelId: "dozo-e2e-model",
      makeDefault: true,
    });

    // On by default for two connections of one provider.
    const settings = await openConnection(page, "Second key");
    const toggle = settings.getByRole("switch", { name: SWITCH });
    await expect(toggle).toBeChecked();

    await openBot(page, botId, "Chief");
    const composer = page.getByRole("combobox", { name: "Message Chief" });
    const asked = `Hello again ${Math.random().toString(36).slice(2, 7)}`;
    await composer.fill(asked);
    await composer.press("Enter");
    // Answered in this chat, after this message: an older reply or a sidebar preview says the same.
    const mine = page.getByTestId("message-user-bubble").filter({ hasText: asked });
    await expect(mine).toBeVisible();
    await expect(
      mine.locator("xpath=following::*[@data-testid='message-bot-bubble'][1]"),
    ).toContainText(REPLY, { timeout: 90_000 });

    const list = await openUserSettings(page, "models");
    const resting = list.locator("li", { has: page.getByTestId("dozo-opens-at") });
    await expect(resting.getByTestId("dozo-opens-at")).toHaveText(/^Opens at /);
    await expect(resting.getByTestId("provider-row-name")).toContainText("Second key");
    await shot(page, resting, "list-light");
    const pooled = (await openConnection(page, "Second key")).getByRole("switch", { name: SWITCH });
    await expect(pooled).toBeChecked();
    await shot(page, pooled, "connection-light");

    await page.evaluate((key) => localStorage.setItem(key, "dark"), APPEARANCE_KEY);
    await page.reload();
    const opens = (await openUserSettings(page, "models")).getByTestId("dozo-opens-at");
    await expect(opens).toBeVisible();
    await shot(page, opens, "list-dark");
    const dark = (await openConnection(page, "Second key")).getByRole("switch", { name: SWITCH });
    await expect(dark).toBeChecked();
    await shot(page, dark, "connection-dark");
  } finally {
    await context.close();
  }
});

import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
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
const WAITING = /^Resumes at .+, when the account opens$/;

async function shot(page: Page, name: string) {
  mkdirSync(`${outDir()}/shots`, { recursive: true });
  await page.screenshot({ path: `${outDir()}/shots/account-wait--${name}.png` });
}

/**
 * The main model on a connection whose quota ran out, its pool turned off and no backup: the run
 * waits for the account instead of failing, the chat says when it goes on, and Stop ends the wait.
 * Its own account: the main model changes.
 */
test("account wait: a run whose every account ran out waits, says when it goes on, and can be stopped", async ({
  browser,
  guard,
}) => {
  const { context, page } = await newAccount(browser, "account-wait");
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
      label: "Spent key",
      credentialId: null,
      modelId: "dozo-e2e-model",
      makeDefault: true,
    });
    const settings = await openUserSettings(page, "models");
    await settings.getByTestId("provider-row-name").filter({ hasText: "Spent key" }).click();
    const toggle = settings.getByRole("switch", { name: SWITCH });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();

    await openBot(page, botId, "Chief");
    const composer = page.getByRole("combobox", { name: "Message Chief" });
    await composer.fill("Plan the week");
    await composer.press("Enter");
    const line = page.getByRole("status").filter({ hasText: WAITING });
    await expect(line).toBeVisible({ timeout: 90_000 });
    await shot(page, "line-light");

    await page.evaluate((key) => localStorage.setItem(key, "dark"), APPEARANCE_KEY);
    await page.reload();
    await expect(line).toBeVisible({ timeout: 30_000 });
    await shot(page, "line-dark");
    await line.click();
    const row = page.locator("[data-row]").filter({ hasText: "Plan the week" });
    await expect(row).toBeVisible();
    await shot(page, "list-dark");
    await row.getByRole("button", { name: "Stop" }).click();
    await expect(line).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await context.close();
  }
});

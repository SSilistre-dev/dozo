import { readWorld } from "../fixtures";
import { expectBotScreen, openBot, openBotPanel } from "../ui";
import { adminBrowser } from "./accounts";
import { expect, test } from "./flow";

/**
 * The local computer provider (docker) starts the team computer from the bot panel; the admin's
 * Computers list stops it, and the panel shows it asleep again. It also ends the run with no
 * computer left running.
 */
test("computer: start from the bot panel, stop from the admin list", async ({
  page,
  browser,
  guard,
}) => {
  test.setTimeout(300_000);
  const world = readWorld();
  await openBot(page, world.chiefId, "Chief");
  await openBotPanel(page);
  // Waking opens the computer's own window once its screen is up.
  await page.getByTestId("computer-preview-open").click();
  await expect(page.getByRole("button", { name: "Take control" })).toBeVisible({
    timeout: 180_000,
  });
  await expectBotScreen(page, "view");
  await page.keyboard.press("Escape");
  // Nobody watches the screen when the admin stops it: a watched one is asked for once more after
  // it drops, and a stopped computer refuses that.
  await page.getByTestId("bot-settings-trigger").click();
  await expect(page.getByTitle(/^Bot screen/)).toHaveCount(0);
  const admin = (await adminBrowser(browser)).page;
  guard.follow(admin);
  await admin.goto("/admin");
  const computers = admin.getByTestId("admin-computers");
  const mine = computers.getByRole("listitem").filter({ hasText: world.user.email });
  await expect(mine).toBeVisible();
  await mine.getByRole("button", { name: "Stop" }).click();
  // The admin confirms the stop. Reloading before the server has answered would drop the request.
  const stopped = admin.waitForResponse(/\/rpc\/dozoAdmin\/stopComputer$/, { timeout: 120_000 });
  await admin.getByRole("alertdialog").getByRole("button", { name: "Stop" }).click();
  expect((await stopped).ok()).toBe(true);
  // The list is read again until the row is gone.
  await expect(async () => {
    await admin.reload();
    await expect(admin.getByTestId("admin-status")).toBeVisible();
    await expect(mine).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 120_000 });
  // The panel shows it asleep again (read again until the stopped state arrives).
  const wake = page.getByTestId("computer-preview-open").filter({ hasText: "Wake" });
  await expect(async () => {
    await page.reload();
    await openBotPanel(page);
    await expect(wake).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 120_000 });
});

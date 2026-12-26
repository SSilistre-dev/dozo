import type { Page } from "@playwright/test";
import { readWorld } from "../fixtures";
import { openBot, openBotPanel, openBotSettings, openUserSettings } from "../ui";
import { rpcAs } from "./accounts";
import { expect, test } from "./flow";

// Three things a user does every week, each through the screens alone: reads and corrects what a
// bot remembers, runs a routine at once and reads its reply, and keeps a saved login up to date.

const TOOL_DONE = "The offline test model saw the tool finish.";
const REPLY = "Hello from the offline Dozo test model.";

async function newBot(page: Page, prefix: string) {
  const name = `${prefix} ${Math.random().toString(36).slice(2, 7)}`;
  const bot = await rpcAs<{ id: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: "team",
  });
  return { id: bot.id, name };
}

/** Asks the offline model to call `remember` with these operations, and waits for it to finish. */
async function remember(page: Page, name: string, operations: unknown[]) {
  const args = Buffer.from(JSON.stringify({ operations })).toString("base64");
  const composer = page.getByRole("combobox", { name: `Message ${name}` });
  // The chat's own replies: the sidebar previews other bots' last replies in the same words.
  const finished = page.getByTestId("message-bot-bubble").filter({ hasText: TOOL_DONE });
  const done = await finished.count();
  await composer.fill(`Remember [e2e-tool:remember b64:${args}]`);
  await composer.press("Enter");
  await expect(finished).toHaveCount(done + 1, { timeout: 60_000 });
}

async function openMemory(page: Page) {
  await openBotSettings(page);
  const memory = page.getByRole("textbox", { name: "Main memory" });
  if (!(await memory.isVisible())) await page.getByRole("button", { name: "Main memory" }).click();
  await expect(memory).toBeVisible();
  return memory;
}

test("everyday: a bot's memory is shown, corrected and forgotten", async ({ page }) => {
  test.setTimeout(240_000);
  const bot = await newBot(page, "Memo");
  await openBot(page, bot.id, bot.name);
  await remember(page, bot.name, [
    { action: "add", content: "Lunch is vegan" },
    { action: "add", content: "The weekly report goes out on Friday" },
  ]);

  // What the bot wrote is what the person reads.
  let memory = await openMemory(page);
  await expect(memory).toHaveValue(/Lunch is vegan/);
  await expect(memory).toHaveValue(/weekly report goes out on Friday/);

  // Cancel leaves it as it was; Save keeps the correction across a reload.
  await memory.fill(`${await memory.inputValue()}Cancel drops this line\n`);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  memory = await openMemory(page);
  await expect(memory).not.toHaveValue(/Cancel drops this line/);
  await memory.fill((await memory.inputValue()).replace("Friday", "Thursday"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // The editor closes once the server took the change (an error keeps it open with its words).
  await expect(memory).toBeHidden();
  await page.reload();
  memory = await openMemory(page);
  await expect(memory).toHaveValue(/weekly report goes out on Thursday/);

  // Asked to forget, the bot drops the entry and the screen shows it gone.
  await remember(page, bot.name, [{ action: "remove", old_text: "Lunch is vegan" }]);
  await page.reload();
  memory = await openMemory(page);
  await expect(memory).not.toHaveValue(/Lunch is vegan/);
  await expect(memory).toHaveValue(/Thursday/);
});

test("everyday: a routine runs at once and its reply is one click from its history", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const bot = await newBot(page, "Routinebot");
  const routine = `Morning ${Math.random().toString(36).slice(2, 7)}`;
  await openBot(page, bot.id, bot.name);
  await openBotPanel(page);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByPlaceholder("Name this routine").fill(routine);
  await page
    .getByPlaceholder("What should this routine do each time it runs?")
    .fill("Summarize the morning in two lines.");
  await page.getByRole("button", { name: "Add trigger" }).click();
  // As in app.spec.ts: the submenu opens on hover, and a click made while it opens closes it again.
  await expect(page.getByRole("menu", { name: "Add trigger" })).toBeFocused();
  await page.getByRole("menuitem", { name: "On a schedule" }).hover();
  await page.getByRole("menuitem", { name: "Every day", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`Created routine "${routine}"`)).toBeVisible();

  const replies = page.getByTestId("message-bot-bubble");
  const before = await replies.count();
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(replies).toHaveCount(before + 1, { timeout: 90_000 });
  await expect(replies.last()).toContainText(REPLY);

  // The history lists the run and leads to the reply it posted.
  const row = page.getByTestId("routine-run-row").first();
  await expect(row.getByRole("link")).toHaveAttribute(
    "href",
    new RegExp(`/app/${bot.id}\\?m=`),
    { timeout: 30_000 },
  );
});

test("everyday: a saved login is made, changed after confirming it's you, and removed only after asking", async ({
  page,
  guard,
}) => {
  test.setTimeout(180_000);
  const world = readWorld();
  const site = `shop-${Math.random().toString(36).slice(2, 7)}.example.test`;
  await openBot(page, world.chiefId, "Chief");
  await openUserSettings(page, "vault");
  const settings = page.getByTestId("user-settings");

  await settings.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Login", exact: true }).click();
  await settings.getByPlaceholder("https://www.example.com").fill(`https://${site}`);
  await settings.getByRole("textbox", { name: "Username", exact: true }).fill("ada@example.test");
  await settings.getByLabel("Password", { exact: true }).fill("not-a-real-password-1");
  await settings.getByRole("button", { name: "Ask first" }).click();
  // A double click saves one login, not two.
  await settings.getByRole("button", { name: "Save", exact: true }).dblclick();
  await expect(settings.getByText(site, { exact: true })).toHaveCount(1);

  await settings.getByText(site, { exact: true }).click();
  guard.allowFromNow(
    /^403 POST \S+\/rpc\/vault\/reveal$/,
    "a session past the identity window is refused the secret, which is what asks to confirm it's you",
  );
  await settings.getByRole("button", { name: "Edit", exact: true }).click();
  // Changing a saved secret asks for the account password first, when the session is not fresh.
  const confirm = page.getByRole("dialog", { name: "Confirm it's you" });
  const username = settings.locator('input[value="ada@example.test"]');
  await expect(confirm.or(username).first()).toBeVisible();
  if (await confirm.isVisible()) {
    await confirm.locator("#confirm-identity-password").fill(world.user.password);
    await confirm.getByRole("button", { name: "Continue" }).click();
  }
  await username.fill("ada.new@example.test");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByText("ada.new@example.test")).toBeVisible();

  // Remove asks before it removes, and says what the bots lose.
  await settings.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(settings.getByText(`Remove ${site}?`)).toBeVisible();
  await settings.getByRole("button", { name: "Remove", exact: true }).last().click();
  await expect(settings.getByRole("button", { name: "New", exact: true })).toBeVisible();
  await expect(settings.getByText(site, { exact: true })).toHaveCount(0);
});

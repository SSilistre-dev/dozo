import type { Locator, Page } from "@playwright/test";
import { openBot } from "../ui";
import { rpcAs } from "./accounts";
import { expect, test } from "./flow";

const REPLY = "Hello from the offline Dozo test model.";
const TOOL_DONE = "The offline test model saw the tool finish.";
// A site the owner never named, so fetching it asks first; a reserved name nothing resolves.
const FETCH = `[e2e-tool:web_fetch b64:${Buffer.from('{"url":"https://dozo-e2e.invalid/"}').toString("base64")}]`;

/** Waits until no run of the bot works or waits. */
async function idle(page: Page, botId: string) {
  await expect
    .poll(async () => {
      const runs = await rpcAs<{ runs: Array<{ botId: string }> }>(page, "runs/list", {
        filter: "active",
      });
      return runs.runs.some((run) => run.botId === botId);
    })
    .toBe(false);
}

async function newBot(page: Page) {
  const name = `Control ${Math.random().toString(36).slice(2, 7)}`;
  const bot = await rpcAs<{ id: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: "team",
  });
  await openBot(page, bot.id, name);
  await idle(page, bot.id);
  // A new bot greets first; its chat is drawn once the greeting shows.
  await expect(replies(page).first()).toBeVisible();
  return { id: bot.id, composer: page.getByRole("combobox", { name: `Message ${name}` }) };
}

/** Sends with Enter once Send is offered, and sees the message leave the composer for the chat. */
async function send(page: Page, composer: Locator, text: string) {
  await composer.fill(text);
  await expect(
    page.getByRole("group", { name: "Message composer" }).getByRole("button", { name: "Send" }),
  ).toBeEnabled();
  await composer.press("Enter");
  await expect(page.getByTestId("message-user-bubble").filter({ hasText: text })).toBeVisible();
  await expect(composer).toHaveValue("");
}

/** The open chat's replies; the sidebar's previews repeat their words. */
const replies = (page: Page) => page.getByRole("main").getByTestId("message-bot-bubble");

/**
 * Stop ends a reply the person no longer wants: the bot stops working, no answer arrives for it,
 * and the next message is answered as usual.
 */
test("chat: Stop ends a running reply and the next message is answered", async ({ page }) => {
  const bot = await newBot(page);
  const before = await replies(page).count();
  await send(page, bot.composer, "Take your time [e2e-slow:15]");
  const stop = page.getByRole("button", { name: "Stop" });
  await stop.click();
  await expect(stop).toHaveCount(0);
  await idle(page, bot.id);
  await expect(replies(page)).toHaveCount(before);

  // The stopped words stay in the chat, so the test model still reads their hold: up to 15 s.
  await send(page, bot.composer, "Short one");
  await expect(replies(page)).toHaveCount(before + 1, { timeout: 60_000 });
  await expect(replies(page).last()).toContainText(REPLY);
});

/**
 * A double click on Send sends once. Sending empties the draft, so the voice button takes Send's
 * place and Stop shows beside it: the second click must neither open voice settings nor stop the
 * reply it just started.
 */
test("chat: a double click on Send sends once and keeps the reply running", async ({ page }) => {
  const bot = await newBot(page);
  const text = "Twice clicked [e2e-slow:15]";
  await bot.composer.fill(text);
  await page
    .getByRole("group", { name: "Message composer" })
    .getByRole("button", { name: "Send" })
    .dblclick();
  const bubble = page.getByTestId("message-user-bubble").filter({ hasText: text });
  await expect(bubble).toBeVisible();
  const stop = page.getByRole("button", { name: "Stop" });
  await expect(stop).toBeVisible();
  // What a stray second click would start (a settings page, a stop) shows within this time.
  await page.waitForTimeout(1_500);
  await expect(page).not.toHaveURL(/[?&]settings=/);
  await expect(stop).toBeVisible();
  await expect(bubble).toHaveCount(1);
  await stop.click();
  await idle(page, bot.id);
});

/**
 * The owner's answers on an approval card: Deny keeps the tool from running and the card says so;
 * "Allow in this chat" runs it and lets the same tool run again here without asking, while another
 * chat with the same bot still asks.
 */
test("chat: an approval denied, then allowed in this chat only", async ({ page }) => {
  test.setTimeout(180_000);
  const before = await rpcAs<{ enabled: boolean; skipApprovals: boolean }>(
    page,
    "autoReview/get",
    {},
  );
  await rpcAs(page, "autoReview/set", { mode: "ask" });
  try {
    const bot = await newBot(page);
    const main = page.getByRole("main");
    const card = (n: number) => main.getByRole("button", { name: "Deny" }).nth(n);

    await send(page, bot.composer, `Read it ${FETCH}`);
    await card(0).click();
    await expect(main.getByText("Denied")).toBeVisible();
    await idle(page, bot.id);
    await expect(main.getByRole("button", { name: "Allow once" })).toHaveCount(0);

    await send(page, bot.composer, `Read it again ${FETCH}`);
    await main.getByRole("button", { name: "Allow in this chat" }).click();
    await expect(replies(page).last()).toContainText(TOOL_DONE, { timeout: 60_000 });
    await idle(page, bot.id);
    const done = await replies(page).filter({ hasText: TOOL_DONE }).count();

    // The same tool again here: no card, it just runs.
    await send(page, bot.composer, `Once more ${FETCH}`);
    await expect(replies(page).filter({ hasText: TOOL_DONE })).toHaveCount(done + 1, {
      timeout: 60_000,
    });
    await expect(main.getByRole("button", { name: "Allow once" })).toHaveCount(0);

    // A new chat with the same bot asks again.
    await page.locator(`[data-roster-bot-id="${bot.id}"]`).click({ button: "right" });
    await page
      .locator('[data-slot="context-menu-content"]')
      .getByRole("menuitem", { name: "New chat" })
      .click();
    await expect(page).toHaveURL(/\?chat=/);
    await send(page, bot.composer, `In the new chat ${FETCH}`);
    await expect(main.getByRole("button", { name: "Allow once" })).toBeVisible({
      timeout: 60_000,
    });
    await main.getByRole("button", { name: "Deny" }).click();
    await idle(page, bot.id);
  } finally {
    await rpcAs(page, "autoReview/set", {
      enabled: before.enabled,
      skipApprovals: before.skipApprovals,
    });
  }
});

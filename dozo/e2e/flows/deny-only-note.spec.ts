import type { Page } from "@playwright/test";
import { connectModelThroughOnboarding } from "../support";
import { openBot } from "../ui";
import { newAccount, rpcAs } from "./accounts";
import { expect, test } from "./flow";

const NOTE = "Only the member who started the request can allow this payment.";
const CARD = "team-visa";
// The bot types the member's saved card into a checkout: a card that only its member may allow.
const PAY = `[e2e-tool:browser_act b64:${Buffer.from(
  JSON.stringify({
    actions: [{ kind: "fill_card", card: CARD, site: "https://shop.example" }],
  }),
).toString("base64")}]`;

/** An RPC inside a named Space (the Space header), as the app sends it there. */
async function rpcIn<T>(page: Page, spaceId: string, procedure: string, body: unknown) {
  const response = await page.request.post(`/rpc/${procedure}`, {
    data: { json: body },
    headers: { "x-rakazo-space-id": spaceId },
  });
  const parsed = (await response.json()) as { json?: T };
  expect(
    response.ok(),
    `${procedure} answered ${response.status()} ${JSON.stringify(parsed).slice(0, 300)}`,
  ).toBe(true);
  return parsed.json as T;
}

/**
 * A member's bot run asks to type the member's saved card. The Space's owner sees that card in
 * the shared chat with Deny alone and one line saying why; the member who started it sees Allow
 * once and no such line. The owner's Deny ends it.
 */
test("approvals: the owner may only deny a member's saved-card payment, and the card says why", async ({
  page,
  browser,
  guard,
}) => {
  test.setTimeout(300_000);
  const name = `Paybot ${Math.random().toString(36).slice(2, 7)}`;
  const bot = await rpcAs<{ id: string }>(page, "bots/create", {
    name,
    title: "",
    description: "",
    notifyOnFinish: true,
    computerMode: "team",
  });
  const spaceId = (await rpcAs<{ current: { id: string } }>(page, "spaces/list")).current.id;
  const invite = await rpcAs<{ url: string }>(page, "spaces/invites/create", { spaceId });
  const member = await newAccount(browser, "deny-only-member");
  await connectModelThroughOnboarding(member.page);
  await rpcAs(member.page, "spaces/invites/accept", { token: invite.url.split("/").pop() });
  await rpcIn(member.page, spaceId, "vault/put", {
    destination: { name: CARD, origin: "", auth: { type: "card" } },
    title: "Team Visa",
    value: JSON.stringify({ number: "4242424242424242", expMonth: 8, expYear: 2030 }),
  });
  await rpcIn(member.page, spaceId, "threads/send", { botId: bot.id, text: `Pay for it ${PAY}` });

  // The owner, in the bot's shared chat: Deny only, and why.
  await openBot(page, bot.id, name);
  const owner = page.getByRole("main");
  const notOffered = owner.getByText(/The tool browser_act is not offered/);
  await expect(owner.getByRole("button", { name: "Deny" }).or(notOffered).first()).toBeVisible({
    timeout: 120_000,
  });
  await expect(notOffered, "the member's run is offered browser_act").toHaveCount(0);
  await expect(owner.getByText(NOTE)).toBeVisible();
  await expect(owner.getByRole("button", { name: /^Allow/ })).toHaveCount(0);

  // The member who started it: Allow once, and no line.
  guard.follow(member.page);
  await member.page.addInitScript((id) => localStorage.setItem("rakazo:space-id", id), spaceId);
  await openBot(member.page, bot.id, name);
  const mine = member.page.getByRole("main");
  await expect(mine.getByRole("button", { name: "Allow once" })).toBeVisible({ timeout: 60_000 });
  await expect(mine.getByRole("button", { name: "Deny" })).toBeVisible();
  await expect(mine.getByText(NOTE)).toHaveCount(0);

  // The owner's Deny stops it, for both.
  await owner.getByRole("button", { name: "Deny" }).click();
  await expect(owner.getByText("Denied")).toBeVisible();
  await expect(mine.getByRole("button", { name: "Allow once" })).toHaveCount(0, {
    timeout: 60_000,
  });
});

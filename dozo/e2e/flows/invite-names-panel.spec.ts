import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { readWorld } from "../fixtures";
import { outDir } from "../scan";
import { openBot, openBotPanel } from "../ui";
import { BASE, newAccount, rpcAs } from "./accounts";
import { expect, test } from "./flow";

async function shot(page: Page, name: string) {
  mkdirSync(`${outDir()}/shots`, { recursive: true });
  await page.screenshot({
    path: `${outDir()}/shots/invite-names-panel--${name}.png`,
    animations: "disabled",
  });
}

type Navigation = { current: { id: string }; spaces: { id: string; name: string }[] };

/**
 * Someone opening an invite link signed out sees, on sign-in and on sign-up, which Space it leads
 * to and who sent it; a link that opens nothing adds no line. After joining, the inviter's
 * "Personal" is told apart from their own by the owner's name.
 */
test("invites: the signed-out link names its Space, and two Personal Spaces read apart", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const owner = await newAccount(browser, "invite-owner");
  const member = await newAccount(browser, "invite-member");
  // Signed out for real: a new context takes the project's saved session unless told otherwise.
  const visitor = await browser.newContext({
    baseURL: BASE,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
  });
  try {
    const nav = await rpcAs<Navigation>(owner.page, "spaces/list");
    const space = nav.spaces.find((entry) => entry.id === nav.current.id);
    expect(space?.name).toBe("Personal");
    const invite = await rpcAs<{ url: string }>(owner.page, "spaces/invites/create", {
      spaceId: nav.current.id,
    });
    const token = new URL(invite.url).pathname.split("/").pop() as string;
    const line = `${owner.user.name} invited you to Personal`;

    const page = await visitor.newPage();
    const preview = page.waitForResponse((r) => r.url().includes("/api/v1/dozo/invite-preview/"));
    await page.goto(`/invite/${token}`);
    expect((await preview).status()).toBe(200);
    await expect(page).toHaveURL(/\/sign-in\?next=/);
    await expect(page.getByText(line, { exact: true })).toBeVisible();
    await shot(page, "sign-in");
    await page.goto(`/sign-up?next=${encodeURIComponent(`/invite/${token}`)}`);
    await expect(page.getByText(line, { exact: true })).toBeVisible();

    const refused = page.waitForResponse((r) => r.url().includes("/api/v1/dozo/invite-preview/"));
    await page.goto(`/invite/${"x".repeat(43)}`);
    expect((await refused).status()).toBe(404);
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expect(page.locator("[data-dozo-invite]")).toHaveCount(0);

    await rpcAs(member.page, "spaces/invites/accept", { token });
    const names = (await rpcAs<Navigation>(member.page, "spaces/list")).spaces.map((s) => s.name);
    expect(names.sort()).toEqual(["Personal", `Personal (${owner.user.name})`].sort());
  } finally {
    await Promise.all([visitor.close(), owner.context.close(), member.context.close()]);
  }
});

/**
 * A bot panel left open reopens after a page load on a wide screen; on a phone-width screen the
 * page shows the chat and the panel waits to be asked for.
 */
test("bot panel: a page load at phone width shows the chat, not the panel left open", async ({
  page,
}) => {
  const world = readWorld();
  const profile = page.getByTestId("bot-settings").getByTestId("bot-profile-header");
  await openBot(page, world.chiefId, "Chief");
  await openBotPanel(page);
  await openBot(page, world.chiefId, "Chief");
  await expect(profile).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await openBot(page, world.chiefId, "Chief");
  // The saved panel came back right after the chat drew; give it that moment before judging.
  await page.waitForTimeout(2_000);
  await expect(profile).toBeHidden();
  await expect(page.getByPlaceholder("Message Chief")).toBeVisible();
  await shot(page, "narrow-chat");
});

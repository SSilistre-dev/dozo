import type { Page, Route } from "@playwright/test";
import { readWorld } from "../fixtures";
import { openBot } from "../ui";
import { expect, test } from "./flow";

/**
 * Holds every message send the page makes until the scenario lets it go, and records the words
 * of each in the order the server is asked.
 */
async function holdSends(page: Page) {
  const asked: string[] = [];
  const held: Route[] = [];
  await page.route("**/rpc/threads/send**", async (route) => {
    const body = route.request().postDataJSON() as { json?: { text?: string } } | null;
    asked.push(body?.json?.text ?? "");
    held.push(route);
  });
  return { asked, held };
}

/** The composer's text field; its placeholder changes once the chat has messages. */
const composerField = (page: Page) => page.getByTestId("composer-bar").locator("textarea");

/** Writes a message and presses Enter, the way a person sends one. */
async function enter(page: Page, words: string) {
  const field = composerField(page);
  await field.fill(words);
  await page.keyboard.press("Enter");
  // The composer takes the message at once, also while the one before is on its way.
  await expect(field).toHaveValue("");
}

/** The vertical place of each message in the chat, to read the order they are shown in. */
async function shownOrder(page: Page, words: readonly string[]) {
  const transcript = page.getByTestId("transcript");
  const places = [];
  for (const text of words) {
    const box = await transcript.getByText(text, { exact: true }).last().boundingBox();
    places.push(box?.y ?? Number.NaN);
  }
  return places;
}

test("messages sent while the first is on its way go out after it, in the order typed, once each", async ({
  page,
}) => {
  const world = readWorld();
  await openBot(page, world.chiefId, "Chief");
  const sends = await holdSends(page);
  const stamp = Date.now();
  const words = [`First ${stamp}`, `Second ${stamp}`, `Third ${stamp}`];

  for (const text of words) await enter(page, text);
  const transcript = page.getByTestId("transcript");
  for (const text of words) await expect(transcript.getByText(text, { exact: true })).toBeVisible();
  const places = await shownOrder(page, words);
  expect(places, "the chat shows them in the order typed").toEqual(
    [...places].sort((a, b) => a - b),
  );
  expect(sends.asked, "only the first went out while it was on its way").toEqual([words[0]]);

  // Each one goes out once the one ahead of it was answered.
  for (let next = 0; next < words.length; next++) {
    await expect.poll(() => sends.held.length).toBe(next + 1);
    await sends.held[next]!.continue();
  }
  await expect.poll(() => sends.asked).toEqual(words);
  await page.unroute("**/rpc/threads/send**");
  // The composer keeps a message as its saved draft until the server has taken it; a reload before
  // that cuts the last send off, and its words rightly come back into the composer.
  await expect
    .poll(() =>
      page.evaluate(
        (last) =>
          Object.entries(localStorage).some(
            ([key, value]) => key.includes("composerDraft") && value.includes(last),
          ),
        words[2]!,
      ),
    )
    .toBe(false);
  // Stored, each once, still in order, and none of them is left in the composer.
  await openBot(page, world.chiefId, "Chief");
  await expect(composerField(page)).toHaveValue("");
  for (const text of words)
    await expect(transcript.getByText(text, { exact: true })).toHaveCount(1);
  const stored = await shownOrder(page, words);
  expect(stored).toEqual([...stored].sort((a, b) => a - b));
});

test("when the first message fails, the ones behind it are not sent and come back to the composer", async ({
  page,
  guard,
}) => {
  guard.allow(/rpc\/threads\/send/, "the scenario makes the server refuse the first message");
  const world = readWorld();
  await openBot(page, world.chiefId, "Chief");
  const sends = await holdSends(page);
  const stamp = Date.now();
  const first = `Will fail ${stamp}`;
  const second = `Waits behind ${stamp}`;

  await enter(page, first);
  await enter(page, second);
  await expect.poll(() => sends.held.length).toBe(1);
  await sends.held[0]!.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ json: { message: "Service unavailable" } }),
  });

  // Nothing typed is lost: both are back, in the order typed, ready to send again.
  await expect(composerField(page)).toHaveValue(`${first}\n${second}`);
  await expect(page.getByTestId("transcript").getByText(second, { exact: true })).toHaveCount(0);
  expect(sends.asked, "the message behind the failed one never went out").toEqual([first]);
});

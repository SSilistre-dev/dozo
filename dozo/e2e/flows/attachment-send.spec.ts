import { mkdirSync } from "node:fs";
import { readWorld } from "../fixtures";
import { outDir } from "../scan";
import { openBot } from "../ui";
import { expect, test } from "./flow";

/** How long the upload is held open: far longer than the message may take to show. */
const HELD_MS = 6_000;
/** From Enter to the message and its files in the chat, while the upload is still held. */
const SHOWN_WITHIN_MS = 1_500;
/** The longest the page's main thread may be busy at once while a large file is sent. */
const LONGEST_TASK_MS = 200;

/**
 * A person sends a message with a large file: the message and its file show in the chat at once,
 * the file uploading inside it, the page stays responsive, and the stored message takes its place
 * once the upload finishes and the bot answers.
 */
test("a message with a large file shows at once and the page stays responsive", async ({
  page,
}) => {
  const world = readWorld();
  await page.addInitScript(() => {
    const seen: number[] = [];
    (window as unknown as { longTasks: number[] }).longTasks = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(entry.duration);
    }).observe({ type: "longtask" });
  });
  await openBot(page, world.chiefId, "Chief");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/api/artifacts",
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await Promise.race([held, new Promise((resolve) => setTimeout(resolve, HELD_MS))]);
      await route.continue();
    },
  );
  // 8 MB: a PDF header and filler, as a scanned document or a slide deck weighs.
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(8 * 1024 * 1024, 0x20)]);
  await page
    .getByTestId("composer-bar")
    .locator('input[type="file"]')
    .setInputFiles({ name: "Quarterly deck.pdf", mimeType: "application/pdf", buffer: pdf });
  const words = `Deck attached ${Date.now()}`;
  await page.getByPlaceholder("Message Chief").fill(words);
  await page.evaluate(() => {
    (window as unknown as { longTasks: number[] }).longTasks.length = 0;
  });

  const sentAt = Date.now();
  await page.keyboard.press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByText(words)).toBeVisible({ timeout: SHOWN_WITHIN_MS });
  await expect(transcript.getByText("Quarterly deck.pdf")).toBeVisible({
    timeout: SHOWN_WITHIN_MS,
  });
  expect(Date.now() - sentAt, "the message showed while its upload was held").toBeLessThan(HELD_MS);
  // The file uploads inside the message, under the loading spinner.
  await expect(transcript.locator('[data-slot="spinner"]')).toBeVisible();
  await expect(page.getByTestId("composer-bar").getByText("Quarterly deck.pdf")).toHaveCount(0);
  mkdirSync(`${outDir()}/shots`, { recursive: true });
  await page.screenshot({ path: `${outDir()}/shots/attachment-send--uploading.png` });

  release();
  await expect(transcript.getByRole("button", { name: "Download Quarterly deck.pdf" })).toBeVisible(
    { timeout: 30_000 },
  );
  const longest = await page.evaluate(() =>
    Math.max(0, ...(window as unknown as { longTasks: number[] }).longTasks),
  );
  expect(longest, "the longest main-thread task while sending").toBeLessThan(LONGEST_TASK_MS);
});

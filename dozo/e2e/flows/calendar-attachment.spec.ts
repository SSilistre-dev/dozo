import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { APPEARANCE_KEY, readWorld } from "../fixtures";
import { outDir } from "../scan";
import { openBot } from "../ui";
import { expect, test } from "./flow";

const EVENT = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//Reservation//EN",
  "BEGIN:VEVENT",
  "UID:reservation-1@example.test",
  "DTSTAMP:20261120T090000Z",
  "SUMMARY:Hotel Aurora\\, check-in",
  "DTSTART;TZID=Europe/Istanbul:20261201T140000",
  "DTEND;TZID=Europe/Istanbul:20261203T110000",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

async function shot(page: Page, name: string) {
  mkdirSync(`${outDir()}/shots`, { recursive: true });
  await page.screenshot({ path: `${outDir()}/shots/calendar-attachment--${name}.png` });
}

/**
 * A person sends a calendar file in a chat: the message shows it as its event (title and date with
 * its time zone), and one tap downloads the .ics. Pictures in both themes.
 */
test("calendar file: sent in a chat, shown as its event, one tap to download", async ({ page }) => {
  const world = readWorld();
  await openBot(page, world.chiefId, "Chief");
  await page
    .getByTestId("composer-bar")
    .locator('input[type="file"]')
    .setInputFiles({
      name: "Hotel Aurora.ics",
      mimeType: "text/calendar",
      buffer: Buffer.from(EVENT),
    });
  const message = page.getByPlaceholder("Message Chief");
  await message.fill("Hotel reservation");
  await page.keyboard.press("Enter");

  const card = page.getByRole("button", { name: "Download Hotel Aurora.ics" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Hotel Aurora, check-in");
  await expect(card).toContainText("2026");

  const [download] = await Promise.all([page.waitForEvent("download"), card.click()]);
  expect(download.suggestedFilename()).toBe("Hotel Aurora.ics");

  for (const theme of ["dark", "light"] as const) {
    await page.evaluate(
      ([key, value]) => localStorage.setItem(key, value),
      [APPEARANCE_KEY, theme],
    );
    await page.reload();
    await expect(card).toBeVisible();
    await expect(card).toContainText("Hotel Aurora, check-in");
    await shot(page, theme);
  }
});

import type { Surface } from "../fixtures";
import { expect } from "../fixtures";

export const onboarding: Surface[] = [
  {
    name: "onboarding: survey",
    group: "onboarding",
    covers: ["onboarding:survey", "route:/onboarding/:step?"],
    async reach({ page, goto, scan }) {
      // Only a billing server asks these questions; this one sends the account on to the app.
      await page.route("**/rpc/me", async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { json: Record<string, unknown> };
        const json = { ...body.json, needsSignupSurvey: true };
        await route.fulfill({ response, json: { json } });
      });
      await goto("/onboarding/survey");
      await expect(page.getByText("Welcome to Dozo")).toBeVisible();
      await scan("survey");
    },
  },
  {
    name: "onboarding: model step, every provider's form",
    group: "onboarding",
    once: true,
    covers: ["onboarding:model"],
    async reach({ page, goto, scan }) {
      await goto("/onboarding/model");
      const heading = page.getByRole("heading", { name: "Connect a model" });
      await expect(heading).toBeVisible();
      // Upstream lists the featured providers as buttons and every provider under "More providers".
      await page.getByRole("button", { name: "More providers", exact: true }).click();
      const provider = page.getByRole("combobox", { name: "Provider" });
      await provider.click();
      await expect(page.getByRole("option").first()).toBeVisible();
      await scan("provider list");
      const names = (await page.getByRole("option").allInnerTexts())
        .map((name) => name.trim())
        .filter(Boolean);
      expect(names.length, "providers listed").toBeGreaterThan(5);
      await page.keyboard.press("Escape");
      for (const name of names) {
        await provider.click();
        await expect(page.getByRole("option").first()).toBeVisible();
        await page.getByRole("option", { name, exact: true }).click();
        await scan(`provider ${name}`);
      }
    },
  },
  {
    name: "onboarding: first bot (an account that has a model)",
    group: "onboarding",
    covers: ["onboarding:bot"],
    async reach({ page, goto }) {
      await goto("/onboarding");
      await page.waitForURL(/\/app\/[^/]+$/, { timeout: 30_000 });
    },
  },
];

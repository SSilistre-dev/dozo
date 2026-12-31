import type { Surface } from "../fixtures";
import { expect } from "../fixtures";
import { gotoStable, openBot } from "../ui";

/**
 * Admin pages need RAKAZO_ADMIN_EMAILS and a verified email, which this stack has not set. `billing`
 * also reports a server that bills, which free access needs to be listed.
 */
async function asAdmin(page: import("@playwright/test").Page, billing = false) {
  const admin = async (route: import("@playwright/test").Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { json?: Record<string, unknown> };
    const me = route.request().url().endsWith("/me")
      ? body.json
      : (body.json?.me as Record<string, unknown> | undefined);
    if (me) {
      me.isAdmin = true;
      if (billing) me.billingEnabled = true;
    }
    await route.fulfill({ response, json: body });
  };
  await page.route("**/rpc/me", admin);
  await page.route("**/rpc/bootstrap", admin);
}

export const routes: Surface[] = [
  {
    name: "artifacts list and a missing artifact",
    group: "routes",
    covers: ["route:/app/artifacts", "route:/app/artifacts/:artifactId"],
    expect5xx: [],
    async reach({ page, goto, scan }) {
      await goto("/app/artifacts");
      await expect(page.getByText("No artifacts yet")).toBeVisible();
      await scan("empty list");
      await goto("/app/artifacts/e2e-no-such-artifact");
      await expect(page.getByText("Resource not found")).toBeVisible();
    },
  },
  {
    name: "invite link that is not valid",
    group: "routes",
    covers: ["route:/invite/:token"],
    async reach({ page, goto }) {
      await goto("/invite/e2e-not-an-invite");
      await expect(page.getByText("This invite link is no longer valid.")).toBeVisible();
    },
  },
  {
    name: "the account's API keys page",
    group: "routes",
    covers: ["route:/account/api-keys"],
    async reach({ page, goto }) {
      await goto("/account/api-keys");
      await expect(page.getByText("Use your bots from scripts and other agents")).toBeVisible();
    },
  },
  {
    name: "join, redeem and review links that name nothing",
    group: "routes",
    covers: ["route:/join/:invitationId", "route:/redeem/:code?", "route:/review/:pageId?"],
    async reach({ goto, scan }) {
      await goto("/join/e2e-no-such-invitation");
      await scan("unknown invitation");
      await goto("/redeem/e2e-no-such-code");
      await scan("unknown code");
      await goto("/review/e2e-no-such-page");
      await scan("unknown page");
    },
  },
  {
    name: "shared-link redirect, unknown bot and unknown team-chat conversation",
    group: "routes",
    covers: ["route:/app/x/:linkId", "route:/app/c/:conversationId"],
    async reach({ goto, scan }) {
      await goto("/app/x/e2e-no-such-link");
      await scan("after /app/x/<unknown>");
      await goto("/app/c/e2e-no-such-conversation");
      await scan("unknown team-chat conversation");
      await goto("/app/e2e-no-such-bot");
      await scan("unknown bot");
    },
  },
  {
    name: "integration setup, OAuth, Slack and computer account callbacks (no code given)",
    group: "routes",
    covers: [
      "route:/integrations/setup",
      "route:/mcp/oauth/callback",
      "route:/messaging/slack/callback",
      "route:/computers/sign-in/callback",
    ],
    async reach({ page, goto, scan }) {
      await goto("/integrations/setup");
      await expect(page.getByText("Add MCP server")).toBeVisible();
      await scan("integration setup");
      await goto("/mcp/oauth/callback");
      await expect(page.getByText("OAuth connection failed")).toBeVisible();
      await scan("mcp oauth failure");
      await goto("/messaging/slack/callback");
      await expect(page.getByText("Could not connect")).toBeVisible();
      await goto("/computers/sign-in/callback");
      await expect(page.getByText("Could not connect")).toBeVisible();
    },
  },
  {
    name: "admin pages (admin flag faked in the browser)",
    group: "routes",
    covers: ["route:/admin/plugins", "route:/admin/templates", "route:/admin/access"],
    expect5xx: [],
    async reach({ page, goto, scan, note }) {
      await asAdmin(page, true);
      // All are sections of the admin page: its navigation stays, the open one marked.
      const section = (name: string) =>
        page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name, exact: true });
      await goto("/admin/plugins");
      await expect(section("Plugins")).toHaveAttribute("aria-current", "page");
      await scan("plugin submissions");
      await goto("/admin/templates");
      await expect(section("Shared bots")).toHaveAttribute("aria-current", "page");
      await scan("shared bots");
      await goto("/admin/access");
      await expect(section("Free access")).toHaveAttribute("aria-current", "page");
      note(
        "admin flag is faked client-side; the api answers 403, so only the page's own copy is scanned",
      );
    },
  },
  {
    name: "Dozo admin page (refused to a member, also with the admin flag faked in the browser)",
    group: "routes",
    covers: ["route:/admin", "route:/admin/*"],
    landsOn: {
      "route:/admin/*": { path: "/admin/:section", reason: "a section's address under /admin" },
    },
    expect5xx: [],
    async reach({ page, goto, scan, note }) {
      // The crawl's account is no admin: the address answers like one that does not exist.
      await goto("/admin");
      await expect(page.getByText("Page not found")).toBeVisible();
      await goto("/admin/settings");
      await expect(page.getByText("Page not found")).toBeVisible();
      // With only the flag faked, the page asks and the real api refuses.
      await asAdmin(page);
      const refused = page.waitForResponse((response) =>
        response.url().includes("/rpc/dozoAdmin/users"),
      );
      await goto("/admin");
      expect((await refused).status()).toBe(403);
      await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
      await expect(page.getByRole("alert")).toBeVisible();
      await scan("refused by the api");
      note(
        "a member with the admin flag faked is refused by the api; the admin pages with real data are the admin scenarios in flows/admin.spec.ts",
      );
    },
  },
  {
    name: "workspace apps: dashboard, mail, calendar (after switching them on in Labs), collections",
    group: "routes",
    once: true,
    covers: [
      "route:/app/dashboard",
      "route:/app/mail",
      "route:/app/calendar",
      "route:/app/board",
      "route:/app/collections",
      "route:/app/collections/:collectionId",
    ],
    async reach({ page, world, scan }) {
      await openBot(page, world.chiefId, "Dozo");
      // The apps are switched on for the visit and back off at the end, so later screens start from
      // the surface a new account has.
      const switchApps = async (on: boolean) => {
        await gotoStable(page, `/app/${world.chiefId}?settings=labs`);
        for (const app of ["dashboard", "mail", "calendar"]) {
          const toggle = page.getByTestId(`lab-${app}-toggle`);
          await expect(toggle).toBeVisible();
          if ((await toggle.getAttribute("aria-checked")) !== String(on)) {
            // The switch flips before the save ends, and a click during a save does nothing.
            const saved = page.waitForResponse((r) => r.url().includes("/rpc/preferences/update"));
            await toggle.click();
            expect((await saved).ok()).toBe(true);
          }
          await expect(toggle).toBeEnabled();
          await expect(toggle).toHaveAttribute("aria-checked", String(on));
        }
        await page.getByRole("button", { name: "Close user settings" }).click();
      };
      const heading = (name: string) => page.getByRole("heading", { name, exact: true });
      await switchApps(true);
      try {
        await gotoStable(page, "/app/dashboard");
        await expect(page.getByTestId("dashboard-page")).toBeVisible();
        await expect(page.getByRole("button", { name: "Resolved" })).toBeVisible();
        await scan("dashboard");
        await gotoStable(page, "/app/mail");
        await expect(page.getByTestId("mail-page")).toBeVisible();
        await scan("mail");
        await gotoStable(page, "/app/calendar");
        await expect(heading("Calendar")).toBeVisible();
        await scan("calendar");
        await gotoStable(page, "/app/board");
        // Boards became lists: the old address opens the page of all lists.
        await expect(page).toHaveURL(/\/app\/collections$/);
        await expect(heading("Lists")).toBeVisible();
        await scan("collections");
        // An unknown id falls back to the page of all lists.
        await gotoStable(page, "/app/collections/e2e-no-such-collection");
        await expect(heading("Lists")).toBeVisible();
      } finally {
        await switchApps(false);
      }
    },
  },
];

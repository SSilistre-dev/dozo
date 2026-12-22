import type { Surface } from "../fixtures";
import { expect } from "../fixtures";
import { NO_RESET_MAIL, openEmailForm, PASSWORD } from "../support";

export const signedOut: Surface[] = [
  {
    name: "hosted sign-in page without a request",
    group: "signed out",
    signedOut: true,
    covers: ["route:/dozo/hosted-login"],
    async reach({ goto, scan }) {
      await goto("/dozo/hosted-login");
      await scan("no audience");
    },
  },
  {
    name: "sign-in",
    group: "signed out",
    signedOut: true,
    covers: ["route:/sign-in", "route:/sign-in/email", "route:/"],
    landsOn: { "route:/": { path: "/sign-in", reason: "signed out, the root is sent to sign-in" } },
    async reach({ page, goto, scan }) {
      await goto("/");
      await expect(page).toHaveURL(/\/(sign-in|sign-up)/);
      await goto("/sign-in");
      await expect(page.getByRole("heading", { name: "Sign in to Dozo" })).toBeVisible();
      await scan("email chooser");
      await openEmailForm(page);
      await goto("/sign-in/email");
      await expect(page.getByPlaceholder("Password")).toBeVisible();
    },
  },
  {
    name: "sign-up",
    group: "signed out",
    signedOut: true,
    covers: ["route:/sign-up", "route:/sign-up/email"],
    async reach({ page, goto, scan }) {
      await goto("/sign-up");
      await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
      await scan("email chooser");
      // A server that mails codes signs up with a name and an address, never a password.
      const { emailCode } = await (await page.request.get("/api/auth/capabilities")).json();
      if (emailCode) await expect(page.getByPlaceholder("Password")).toHaveCount(0);
      await goto("/sign-up/email");
      // There the address leads to the code sign-up, so no verification link can strand an account.
      if (emailCode) await expect(page).toHaveURL(/\/sign-up$/);
      else await expect(page.getByPlaceholder("Password")).toBeVisible();
    },
  },
  {
    name: "sign-in wrong password",
    group: "signed out",
    signedOut: true,
    once: true,
    async reach({ page, goto, world: _w }) {
      await goto("/sign-in");
      await openEmailForm(page);
      await page.getByPlaceholder("Your email address").fill("nobody-e2e@example.test");
      await page.getByPlaceholder("Password").fill(`${PASSWORD}-wrong`);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        page
          .getByRole("alert")
          .or(page.getByText(/invalid|incorrect|wrong|not found|try again/i))
          .first(),
      ).toBeVisible();
    },
  },
  {
    name: "forgot-password",
    group: "signed out",
    signedOut: true,
    covers: ["route:/forgot-password"],
    async reach({ page, goto, scan }) {
      await goto("/forgot-password");
      const send = page.getByRole("button", { name: "Send reset link" });
      const capabilities = await (await page.request.get("/api/auth/capabilities")).json();
      if (!capabilities.passwordReset) {
        // A server that sends no mail says so and offers no form.
        await expect(page.getByText(NO_RESET_MAIL)).toBeVisible();
        await expect(page.getByRole("link", { name: "Back to sign in" })).toBeVisible();
        await expect(send).toHaveCount(0);
        return;
      }
      await expect(send).toBeVisible();
      await scan("form");
      await page.getByLabel("Email", { exact: true }).fill("nobody-e2e@example.test");
      await send.click();
      await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    },
  },
  {
    name: "reset-password (no token, then token)",
    group: "signed out",
    signedOut: true,
    covers: ["route:/reset-password"],
    async reach({ page, goto, scan }) {
      await goto("/reset-password");
      await expect(
        page.getByRole("heading", { name: "This link is no longer valid" }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Request a new link" })).toBeVisible();
      await scan("invalid link");
      await goto("/reset-password?token=e2e-not-a-token");
      await expect(page.getByRole("button", { name: "Reset password" })).toBeVisible();
    },
  },
  {
    name: "verification link results (no word from the server, expired, not valid)",
    group: "signed out",
    signedOut: true,
    covers: ["route:/verify-email"],
    async reach({ page, goto, scan }) {
      // The server's redirects after checking a link; flows/verify.spec.ts follows real links.
      await goto("/verify-email?v=e2e-not-a-mark");
      await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
      await scan("neutral");
      await goto("/verify-email?v=e2e-not-a-mark&error=TOKEN_EXPIRED");
      await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
      await scan("expired");
      await goto("/verify-email?error=INVALID_TOKEN");
      await expect(
        page.getByRole("heading", { name: "This link is no longer valid" }),
      ).toBeVisible();
    },
  },
  {
    name: "shared page that does not exist",
    group: "signed out",
    signedOut: true,
    covers: ["route:/p/:slugToken"],
    async reach({ page, goto }) {
      await goto("/p/e2e-not-a-page");
      await expect(page.getByText("This page isn't available")).toBeVisible();
    },
  },
  {
    name: "integration callback",
    group: "signed out",
    signedOut: true,
    covers: ["route:/integrations/callback"],
    async reach({ page, goto }) {
      await goto("/integrations/callback");
      await expect(page.getByText("You can close this window.")).toBeVisible();
    },
  },
  {
    name: "sso callback",
    group: "signed out",
    signedOut: true,
    blankByDesign:
      "SsoCallbackPage renders null: it relays the result to the opener and closes the window",
    covers: ["route:/sso/callback"],
    async reach({ page }) {
      await page.goto("/sso/callback", { waitUntil: "domcontentloaded" });
    },
  },
  {
    name: "404",
    group: "signed out",
    signedOut: true,
    covers: ["route:*"],
    async reach({ page, goto }) {
      await goto("/this-route-does-not-exist");
      await expect(page.locator('[data-rakazo-app-state="ready"]')).toBeVisible();
    },
  },
  {
    name: "Dozo admin page answers like an unknown address",
    group: "signed out",
    signedOut: true,
    async reach({ page, goto }) {
      await goto("/admin");
      await expect(page.getByText("Page not found")).toBeVisible();
      await expect(page).toHaveURL(/\/admin$/);
    },
  },
  {
    name: "signed-in routes sent to sign-in",
    group: "signed out",
    signedOut: true,
    // Upstream's server defaults page keeps its own route (the Dozo admin page answers the rest); it
    // is the signed-out visit that reaches it, since it needs a real admin and a member is sent away.
    covers: ["route:/admin/defaults"],
    async reach({ page, goto }) {
      for (const path of [
        "/app",
        "/onboarding",
        "/app/artifacts",
        "/invite/e2e-token",
        "/admin/access",
        "/admin/plugins",
        "/admin/defaults",
        "/admin/templates",
        "/integrations/setup",
        "/mcp/oauth/callback",
        "/messaging/slack/callback",
      ]) {
        await goto(path);
        await expect(page).toHaveURL(/\/sign-in/);
      }
    },
  },
];

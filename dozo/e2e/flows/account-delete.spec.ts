import { PASSWORD } from "../support";
import { openUserSettings } from "../ui";
import { emailFormTr, newAccount } from "./accounts";
import { expect, test } from "./flow";

/**
 * Deleting an account cannot be undone, so it asks for the password: a wrong one is refused with a
 * line and keeps the account; the right one deletes it and signs out, and the address then signs in
 * like one that never had an account.
 */
test("account: deleted with its password, and its sign-in is refused afterwards", async ({
  browser,
  guard,
}) => {
  const { context, page, user } = await newAccount(browser, "delete");
  guard.follow(page);
  guard.allow(/40[01] POST [^ ]*\/api\/auth\/delete-user/, "a wrong password is refused on purpose");
  guard.allow(/401 POST [^ ]*\/api\/auth\/sign-in\/email/, "the deleted account cannot sign in");
  try {
    await page.goto("/onboarding");
    await page.getByRole("button", { name: "Later" }).click();
    await page.waitForURL(/\/app\/[^/?]+/);
    const settings = await openUserSettings(page, "general");
    await settings.getByTestId("delete-account").click();
    const password = settings.getByLabel("Current password");
    const remove = settings.getByRole("button", { name: "Delete account" });
    await expect(remove).toBeDisabled();

    await password.fill("not-the-password");
    await remove.click();
    await expect(settings.getByRole("alert")).toBeVisible();
    await expect(settings).toContainText(user.email);
    await expect(page).not.toHaveURL(/\/sign-in/);

    await password.fill(PASSWORD);
    // Reads the app starts while the deletion runs (its own change signals) can land after the
    // session is gone; the page then leaves for sign-in. Only from here on, and only a 401.
    guard.allowFromNow(/^401 POST [^ ]*\/rpc\//, "reads in flight when the account is deleted");
    await remove.click();
    await expect(page).toHaveURL(/\/sign-in/);

    await emailFormTr(page, "/sign-in");
    await page.getByPlaceholder("E-posta adresiniz").fill(user.email);
    await page.getByPlaceholder("Parola").fill(PASSWORD);
    await page.getByRole("button", { name: "Oturum aç", exact: true }).click();
    await expect(page.getByText("E-posta ya da parola yanlış")).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in/);
  } finally {
    await context.close();
  }
});

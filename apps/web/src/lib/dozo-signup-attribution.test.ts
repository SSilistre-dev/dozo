import { afterEach, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({ rememberSignupAttribution: vi.fn() }));
vi.mock("@rakazo/core/signup-attribution", () => core);

import { rememberSignupAttribution } from "./dozo-signup-attribution";

afterEach(() => vi.clearAllMocks());

const visit = (href: string, referrer = "") => ({
  location: { href },
  document: { cookie: "", referrer },
});

it("loads nothing for a visit that names no campaign and comes from no other site", async () => {
  rememberSignupAttribution(visit("https://app.example.test/sign-up?plan=pro"));
  await Promise.resolve();
  expect(core.rememberSignupAttribution).not.toHaveBeenCalled();
});

it.each([
  ["a campaign", visit("https://app.example.test/sign-up?x=1&utm_campaign=spring")],
  ["another site", visit("https://app.example.test/sign-up", "https://other.example.test/")],
])("hands a visit with %s to the recording", async (_name, browser) => {
  rememberSignupAttribution(browser);
  await vi.waitFor(() => expect(core.rememberSignupAttribution).toHaveBeenCalledWith(browser));
});

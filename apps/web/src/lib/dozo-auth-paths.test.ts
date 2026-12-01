import { expect, it } from "vitest";
import { authPath } from "./dozo-auth-paths";

it("knows the auth addresses, with or without a closing slash", () => {
  expect(authPath("/sign-in")).toBe("/sign-in");
  expect(authPath("/sign-up/email/")).toBe("/sign-up/email");
  expect(authPath("/forgot-password")).toBe("/forgot-password");
});

it("knows no other address", () => {
  for (const path of ["/", "/app", "/sign-in/other", "/reset-password", "/constructor"])
    expect(authPath(path)).toBeUndefined();
});

import { expect, it } from "vitest";
import { pageBrowserRequestSchema } from "./dozo-page-browser-schema.js";

it("passes the sites a call must leave alone on to the computer", () => {
  const requests = [
    { command: "act", actions: [{ kind: "click", ref: "e1" }] },
    { command: "run", code: "page.reload()" },
  ];
  for (const request of requests) {
    const locked = { ...request, lockedSites: ["example.test"] };
    expect(pageBrowserRequestSchema.parse(locked)).toMatchObject(locked);
    expect(pageBrowserRequestSchema.parse(request)).not.toHaveProperty("lockedSites");
    // One that cannot be read is refused whole, never sent without its sites.
    expect(pageBrowserRequestSchema.safeParse({ ...request, lockedSites: "x" }).success).toBe(
      false,
    );
  }
});

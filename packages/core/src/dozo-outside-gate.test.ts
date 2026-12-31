import { describe, expect, it } from "vitest";
import {
  clicksBeforeTyping,
  DOZO_EXPLICIT_APPROVAL_TOOLS,
  outsideRunToolRequiresApproval,
  ownComputerSends,
  siteAlwaysAllowed,
  toolResultTaintsRun,
  writesSavedContext,
} from "./dozo-outside-gate.js";
import type { ActionApprovalRule } from "./runs/action-approval.js";
import {
  planActionGate,
  toolAllowsStandingApproval,
  toolRequiresExplicitApproval,
} from "./runs/action-approval.js";

// planActionGate and the explicit tools are the branded ones (dozo/brand/brand.json).

describe("tools a person approves every time", () => {
  it.each(DOZO_EXPLICIT_APPROVAL_TOOLS)("holds %s, which no saved rule may allow", (name) => {
    expect(toolRequiresExplicitApproval(name)).toBe(true);
    expect(toolAllowsStandingApproval(name)).toBe(false);
  });
});

describe("outsideRunToolRequiresApproval", () => {
  it("gates every built-in not known to only look, in a webhook's run alone", () => {
    for (const name of ["schedule_cancel", "browser_run", "reply_business_chat", "a_new_tool"]) {
      expect(outsideRunToolRequiresApproval("webhook", name), name).toBe(true);
      expect(outsideRunToolRequiresApproval("user", name), name).toBe(false);
    }
    for (const name of ["read_file", "web_search", "list_bots"])
      expect(outsideRunToolRequiresApproval("webhook", name), name).toBe(false);
  });
});

describe("toolResultTaintsRun", () => {
  it("counts every result but the bot's own state, a new tool's included", () => {
    for (const name of ["web_fetch", "browser_run", "shell", "read_phone_call", "a_new_tool"])
      expect(toolResultTaintsRun(name), name).toBe(true);
    for (const name of ["save_memory", "ask_user", "write_file"])
      expect(toolResultTaintsRun(name), name).toBe(false);
  });
});

describe("writesSavedContext", () => {
  it("is a memory or a skill later runs trust", () => {
    for (const name of ["remember", "save_memory", "suggest_team_learning", "skill_manage"])
      expect(writesSavedContext(name)).toBe(true);
    expect(writesSavedContext("scratchpad_add")).toBe(false);
  });
});

describe("ownComputerSends", () => {
  it.each([
    ["shell", {}, "other"],
    ["browser_run", {}, "other"],
    ["sandbox", { action: "exec" }, "other"],
    ["sandbox", { action: "list" }, undefined],
    ["browser_navigate", {}, "page"],
    ["open_path", { path: " HTTPS://example.test" }, "page"],
    ["open_path", { path: "notes.txt" }, undefined],
    ["open_path", {}, undefined],
    ["browser_act", { actions: [{ kind: "click" }, { kind: "upload" }] }, "page"],
    ["browser_act", { actions: [{ kind: "click" }, null] }, undefined],
    ["browser_act", {}, undefined],
    ["computer_act", { actions: [{ kind: "type" }] }, "other"],
    ["computer_act", { actions: [{ kind: "key" }] }, "other"],
    ["computer_act", { actions: [{ kind: "focus", uri: "https://example.test" }] }, "other"],
    ["computer_act", { actions: [{ kind: "click" }] }, undefined],
    ["launch_app", { uri: "https://example.test" }, "other"],
    ["launch_app", {}, undefined],
    ["show_products", { items: [{ href: "https://example.test/a" }] }, "other"],
    ["show_products", { items: [{ images: ["https://example.test/a.png"] }] }, "other"],
    ["show_products", { items: [null, { href: "nowhere" }] }, undefined],
    ["show_products", {}, undefined],
    ["list_files", {}, undefined],
  ])("%s %j sends to %s", (name, args, sends) => {
    expect(ownComputerSends(name, args)).toBe(sends);
  });
});

describe("clicksBeforeTyping", () => {
  it("is true only when typing follows a click", () => {
    const kinds = (...names: string[]) => ({ actions: names.map((kind) => ({ kind })) });
    expect(clicksBeforeTyping(kinds("click", "fill"))).toBe(true);
    expect(clicksBeforeTyping(kinds("fill", "click"))).toBe(false);
    expect(clicksBeforeTyping(kinds("fill"))).toBe(false);
  });
});

describe("siteAlwaysAllowed", () => {
  const rule = (matchValue: string, more: Partial<ActionApprovalRule> = {}) =>
    ({ effect: "always_allow", matchKind: "site", matchValue, ...more }) as ActionApprovalRule;

  it("takes a site's own allow for any tool, and every-site only for a fetch", () => {
    expect(siteAlwaysAllowed([rule("Example.test")], "example.test", "paid_request")).toBe(true);
    expect(siteAlwaysAllowed([rule("*")], "example.test", "web_fetch")).toBe(true);
    expect(siteAlwaysAllowed([rule("*")], "example.test", "paid_request")).toBe(false);
    expect(siteAlwaysAllowed([rule("*")], "example.test")).toBe(false);
    for (const other of [
      rule("other.test"),
      rule("example.test", { effect: "deny" }),
      rule("example.test", { matchKind: "tool" }),
    ])
      expect(siteAlwaysAllowed([other], "example.test", "web_fetch")).toBe(false);
  });
});

describe("planActionGate with what outside content adds", () => {
  const resolved = (source = "default", decision = "allow") =>
    ({ source, decision, matchingRules: [], decisiveRules: [] }) as unknown as Parameters<
      typeof planActionGate
    >[0]["resolved"];
  const plan = (more: Partial<Parameters<typeof planActionGate>[0]>) =>
    planActionGate({
      resolved: resolved(),
      mode: "ask",
      consequential: false,
      checkerConfigured: true,
      ...more,
    });

  it("checks a review-only call with the approval model in Auto, and nowhere else", () => {
    expect(plan({ reviewOnly: true, mode: "auto" })).toBe("judge");
    expect(plan({ reviewOnly: true })).toBe("allow");
    expect(plan({ reviewOnly: true, mode: "never" })).toBe("allow");
    expect(plan({ reviewOnly: true, mode: "auto", checkerConfigured: false })).toBe("allow");
  });

  it("asks about a new destination over a rule for the tool", () => {
    const always = resolved("always_allow");
    expect(plan({ newDestination: true, resolved: always, consequential: true })).toBe("ask");
    expect(
      plan({ newDestination: true, resolved: always, consequential: true, mode: "auto" }),
    ).toBe("judge");
    expect(plan({ resolved: always, consequential: true })).toBe("allow");
  });

  it("asks a person in Never ask when someone else could have asked for the call", () => {
    expect(plan({ mode: "never", consequential: true })).toBe("allow");
    expect(plan({ mode: "never", consequential: true, steerable: true })).toBe("ask");
    expect(plan({ mode: "never", purchase: true })).toBe("ask");
    expect(plan({ mode: "never", resolved: resolved("deny", "deny"), steerable: true })).toBe(
      "deny",
    );
  });
});

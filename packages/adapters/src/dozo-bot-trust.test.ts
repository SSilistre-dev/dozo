import type { MessageBlock } from "@rakazo/contracts";
import type { ActionApprovalRule } from "@rakazo/core";
import { approvalModeFromPreference } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  dozoBotAlwaysAsks,
  dozoBotTrustAsk,
  dozoBotTrustLoader,
  dozoBotTrustPreference,
  dozoBotTrustRules,
} from "./dozo-bot-trust.js";
import { CHAT_ALLOW } from "./dozo-chat-allow.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { approvalModeForRunContext } from "./runs/assembly/run-context.js";
import { createRunTrustLoaders } from "./runs/assembly/run-trust.js";

const AUTO = { enabled: true, skipApprovals: false };
const NEVER = { enabled: false, skipApprovals: true };

const ctxWith = (preference: { enabled: boolean; skipApprovals: boolean }) =>
  ({ trust: { loadAutoReviewPreference: async () => preference } }) as unknown as RunContext;

describe("dozoBotTrustPreference", () => {
  it("asks in every mode for a bot that always asks, and says so", async () => {
    for (const preference of [AUTO, NEVER, { ...NEVER, awayMode: "never" as const }]) {
      const effective = dozoBotTrustPreference("always_ask", preference);
      expect(approvalModeFromPreference(effective)).toBe("ask");
      expect(approvalModeFromPreference(effective, { direct: false })).toBe("ask");
      expect(await dozoBotAlwaysAsks(ctxWith(effective))).toBe(true);
    }
  });

  it("keeps a trusted bot's away restriction after outside steering", async () => {
    const preference = dozoBotTrustPreference("trusted", { ...AUTO, awayMode: "ask" });
    const ctx = ctxWith(preference);
    ctx.trust.directOwnerChatRun = true;
    ctx.trust.receivedAwaySteering = async () => false;
    expect(await approvalModeForRunContext(ctx)).toBe("never");
    ctx.trust.receivedAwaySteering = async () => true;
    expect(await approvalModeForRunContext(ctx)).toBe("ask");
  });

  it("never asks for a trusted bot, and keeps the member's mode by default", async () => {
    expect(approvalModeFromPreference(dozoBotTrustPreference("trusted", AUTO))).toBe("never");
    const kept = dozoBotTrustPreference("default", AUTO);
    expect(kept).toBe(AUTO);
    expect(await dozoBotAlwaysAsks(ctxWith(kept))).toBe(false);
    // An Ask preference the member picked is not a bot that always asks.
    expect(await dozoBotAlwaysAsks(ctxWith({ enabled: false, skipApprovals: false }))).toBe(false);
  });
});

describe("dozoBotTrustLoader", () => {
  it("trusts only a run of the owner's own words, and reads the level once", async () => {
    let reads = 0;
    let allowNeverAsk = true;
    const db = {
      space: { findUniqueOrThrow: async () => ({ organization: { allowNeverAsk } }) },
      $queryRaw: async () => {
        reads++;
        return [{ level: "trusted", setBy: "owner", ownerId: "owner" }];
      },
    } as unknown as Parameters<typeof dozoBotTrustLoader>[0];
    const key = { botId: "bot", userId: "owner", spaceId: "space" };
    const own = dozoBotTrustLoader(db, { ...key, ownerWords: true });
    expect(await own()).toBe("trusted");
    expect(await own()).toBe("trusted");
    expect(reads).toBe(1);
    // The organization turned off Never ask while the run works.
    allowNeverAsk = false;
    expect(await own()).toBe("default");
    const outside = dozoBotTrustLoader(db, { ...key, ownerWords: false });
    expect(await outside()).toBe("default");
  });
});

describe("a trusted bot in the run's trust loaders (run-trust.ts)", () => {
  const db = {
    space: { findUniqueOrThrow: async () => ({ organization: { allowNeverAsk: true } }) },
    $queryRaw: async () => [{ level: "trusted", setBy: "owner", ownerId: "owner" }],
    // The member picked no mode: Auto review, as upstream's default.
    spaceSettingOverride: { findUnique: async () => null },
    userActionAutoReviewPreference: { findUnique: async () => null },
    actionAutoReviewPreference: { findUnique: async () => null },
  };
  const mode = async (
    trigger: string,
    ownerStartedRun: boolean,
    messagingChannelRun = false,
    directOwnerChatRun?: boolean,
  ) =>
    approvalModeFromPreference(
      await createRunTrustLoaders({ prisma: db } as never, {
        run: { userId: "owner", spaceId: "space", trigger, threadId: "thread" },
        runId: "run",
        botId: "bot",
        taskPrompt: "Tidy the inbox",
        ownerStartedRun,
        directOwnerChatRun,
        messagingChannelRun,
        sourceMessage: null,
        connectedPlugins: [],
      }).loadAutoReviewPreference(),
    );

  it("runs the owner's own message in Never ask", async () => {
    expect(await mode("user", true)).toBe("never");
  });

  it("keeps the owner's own mode in a chat app's run, a webhook's or another bot's", async () => {
    expect(await mode("messaging", true, true)).toBe("auto");
    expect(await mode("messaging", true, false, false)).toBe("auto");
    expect(await mode("webhook", false)).toBe("auto");
    expect(await mode("bot_message", false)).toBe("auto");
  });

  it("holds a routine to Always ask even when the member picked Never ask while away", async () => {
    const never = { findUnique: async () => ({ ...NEVER, awayMode: "never" }) };
    const prisma = {
      ...db,
      $queryRaw: async () => [{ level: "always_ask" }],
      userActionAutoReviewPreference: never,
      actionAutoReviewPreference: never,
    };
    const trust = createRunTrustLoaders({ prisma } as never, {
      run: { userId: "owner", spaceId: "space", trigger: "routine", threadId: "thread" },
      runId: "run",
      botId: "bot",
      taskPrompt: "Tidy the inbox",
      ownerStartedRun: true,
      messagingChannelRun: false,
      sourceMessage: null,
    });
    const ctx = { trust } as RunContext;
    expect(await approvalModeForRunContext(ctx)).toBe("ask");
    expect(await dozoBotAlwaysAsks(ctx)).toBe(true);
  });
});

describe("dozoBotTrustRules", () => {
  const rules: ActionApprovalRule[] = [
    { effect: "always_allow", matchKind: "tool", matchValue: "gmail_send" },
    { effect: "require_approval", matchKind: "tool", matchValue: "calendar_create" },
    { effect: "deny", matchKind: "tool", matchValue: "drive_delete" },
  ];

  it("drops every allow rule for a bot that always asks, and keeps block and ask rules", () => {
    expect(dozoBotTrustRules("always_ask", rules)).toEqual(rules.slice(1));
    expect(dozoBotTrustRules("trusted", rules)).toBe(rules);
    expect(dozoBotTrustRules("default", rules)).toBe(rules);
  });
});

describe("dozoBotTrustAsk", () => {
  const card: MessageBlock = {
    kind: "ask",
    approvalEffectId: "effect-1",
    text: "Send the email?",
    status: "pending",
    actions: [
      { id: "allow", label: "Allow once" },
      { id: CHAT_ALLOW, label: "Allow in this chat" },
      { id: "always", label: "Always allow this tool" },
      { id: "deny", label: "Deny" },
    ],
  };

  it("offers only Allow once and Deny for a bot that always asks", () => {
    const asked = dozoBotTrustAsk(card, { dozoAlwaysAsk: true });
    expect(asked.kind === "ask" && asked.actions?.map((action) => action.id)).toEqual([
      "allow",
      "deny",
    ]);
  });

  it("leaves any other card as built", () => {
    expect(dozoBotTrustAsk(card, { dozoAlwaysAsk: false })).toBe(card);
    expect(dozoBotTrustAsk(card)).toBe(card);
  });
});

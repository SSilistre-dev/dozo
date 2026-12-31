import { describe, expect, it, vi } from "vitest";
import { userComputerCard, userComputerGate } from "./dozo-user-computer.js";
import type { RunContext } from "./runs/assembly/run-context.js";

const SHELL = "user_computer_shell";
const ACT = "user_computer_act";

function context(
  options: { paired?: boolean; permanent?: boolean; trigger?: string; pages?: object[][] } = {},
) {
  const pages = [...(options.pages ?? [])];
  const findFirst = vi.fn(async (_query: unknown): Promise<object | null> => ({ id: "effect-1" }));
  const findMany = vi.fn(async (_query: unknown) => pages.shift() ?? []);
  const ctx = {
    run: { userId: "user-1", spaceId: "space-1", trigger: options.trigger ?? "user" },
    deps: {
      userDevices: {
        pairedSince: async () => (options.paired === false ? null : new Date(1_000)),
      },
      prisma: {
        externalEffect: { findFirst, findMany },
        space: {
          findUniqueOrThrow: async () => ({
            organization: { allowPermanentApprovals: options.permanent ?? true },
          }),
        },
      },
    },
  } as unknown as RunContext;
  return { ctx, findFirst, findMany };
}

describe("userComputerGate", () => {
  it("refuses what a rule blocks in every mode, and runs the rest in Never ask", async () => {
    const { ctx } = context();
    expect(await userComputerGate(ctx, true, SHELL, {}, "never")).toBe("deny");
    expect(await userComputerGate(ctx, false, SHELL, {}, "never")).toBe("allow");
  });

  it("leaves a routine to the approval model in Auto, and asks when there is none", async () => {
    const { ctx, findFirst } = context({ trigger: "routine" });
    expect(await userComputerGate(ctx, false, SHELL, {}, "auto", true)).toBe("judge");
    expect(await userComputerGate(ctx, false, SHELL, {}, "auto")).toBe("ask");
    expect(await userComputerGate(ctx, false, SHELL, {}, "ask", true)).toBe("ask");
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("asks until this member allowed a command in this space since the computer was paired", async () => {
    const { ctx, findFirst } = context();
    expect(await userComputerGate(ctx, false, SHELL, {}, "ask")).toBe("allow");
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          kind: SHELL,
          spaceId: "space-1",
          run: { userId: "user-1" },
          createdAt: { gte: new Date(1_000) },
        }),
      }),
    );
    findFirst.mockResolvedValueOnce(null);
    expect(await userComputerGate(ctx, false, SHELL, {}, "auto", true)).toBe("ask");
  });

  it("asks each time with no paired computer, or without permanent approvals", async () => {
    for (const options of [{ paired: false }, { permanent: false }])
      expect(await userComputerGate(context(options).ctx, false, SHELL, {}, "ask")).toBe("ask");
  });

  it("allows a screen tool only in an app already allowed here, however far back", async () => {
    const page = Array.from({ length: 200 }, (_, i) => ({
      id: `e${i}`,
      request: i ? { app: "Finder" } : null,
    }));
    const { ctx, findMany } = context({
      pages: [page, [{ id: "old", request: { app: "Notes" } }]],
    });
    expect(await userComputerGate(ctx, false, ACT, { app: " notes " }, "ask")).toBe("allow");
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { id: "e199" }, skip: 1 }),
    );
    expect(await userComputerGate(context().ctx, false, ACT, { app: "Mail" }, "ask")).toBe("ask");
    expect(await userComputerGate(ctx, false, ACT, {}, "ask")).toBe("ask");
  });
});

describe("userComputerCard", () => {
  const card = (name: string, args: Record<string, unknown>, onceOnly = false) =>
    userComputerCard("effect-1", name, args, ["hunter2"], onceOnly);

  it("asks for the Space, or once, and shows the command with its folder", () => {
    expect(card(SHELL, { command: "make", cwd: " ~/app " })).toMatchObject({
      text: "Run on your computer?",
      detail: "cd ~/app\nmake",
      actions: [
        { id: "allow", label: "Allow in this space" },
        { id: "deny", label: "Deny" },
      ],
    });
    expect(card(SHELL, { command: "make" }, true).actions?.[0]?.label).toBe("Allow once");
    expect(card(ACT, { app: "Notes" }, true).actions?.[0]?.label).toBe("Allow once");
    expect(card(SHELL, {}).detail).toBe("");
  });

  it("names the chosen computer, or its id, and hides secrets", () => {
    expect(card(SHELL, { command: "echo hunter2", computer: "My *Mac*" })).toMatchObject({
      text: "Run on My \\*Mac\\*?",
      detail: "echo [redacted]",
    });
    expect(card(SHELL, { command: "ls", computerId: "device-2" }).text).toBe(
      "Run on computer device-2?",
    );
  });

  it("shows every step and anything else a screen call takes", () => {
    const steps = card(ACT, {
      app: "Notes",
      query: "Inbox",
      limit: 3,
      actions: [
        { kind: "type", text: "hi", element: 4 },
        { kind: "set", value: "x", element: 0 },
        { kind: "key", key: "s", modifiers: ["cmd"] },
        { kind: "key", key: "Return" },
        { kind: "scroll", direction: "down" },
        { kind: "menu", path: ["File", "Save"] },
        { kind: "menu" },
        { kind: "wait", ms: 5 },
        { kind: "click", x: 0, y: 7 },
        { kind: "type" },
        { kind: "set" },
        { kind: "scroll" },
        { kind: "wait" },
        null,
      ],
    });
    expect(steps.text).toBe("Use Notes on your computer?");
    expect(steps.detail?.split("\n")).toEqual([
      'type "hi" [4]',
      'set [0] to "x"',
      "key cmd+s",
      "key Return",
      "scroll down",
      "menu File > Save",
      "menu ",
      "wait 5ms",
      "click 0,7",
      'type ""',
      'set to ""',
      "scroll ",
      "wait 0ms",
      "action",
      "query: Inbox",
      "limit: 3",
    ]);
    const bare = card(ACT, {});
    expect(bare.text).toBe("Use an app on your computer?");
    expect(bare.detail).toBeUndefined();
  });
});

import type { DozoCommandRuleView } from "@rakazo/core";
import { approvalModeFromPreference } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const upstream = vi.hoisted(() => ({ plan: "allow" as "allow" | "ask" | "deny" | "real" }));
const rules = vi.hoisted(() => ({ read: vi.fn(async (): Promise<DozoCommandRuleView[]> => []) }));

vi.mock("./runs/tools/run-tools-user-computer.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runs/tools/run-tools-user-computer.js")>();
  return {
    ...actual,
    userComputerGate: vi.fn(async (...input: Parameters<typeof actual.userComputerGate>) =>
      upstream.plan === "real" ? actual.userComputerGate(...input) : upstream.plan,
    ),
  };
});
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  readDozoCommandRules: rules.read,
}));

import { dozoCommandBlockRefusal } from "./dozo-command-gate.js";
import {
  buildApprovalAskBlock,
  dozoCardArgs,
  userComputerGate,
} from "./dozo-user-computer-gate.js";
import type { RunContext } from "./runs/assembly/run-context.js";

const SHELL = "user_computer_shell";
const KEY = { userId: "user-1", botId: "bot-1" };

const rule = (
  words: string[],
  effect: DozoCommandRuleView["effect"] = "allow",
  more: Partial<DozoCommandRuleView> = {},
): DozoCommandRuleView => ({ words, cwd: "", effect, computer: "user", ...more });

function context(skipApprovals = false, enabled = false) {
  return {
    deps: {
      prisma: {
        space: {
          findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals: true } }),
        },
      },
    },
    run: { userId: "user-1", spaceId: "space-1" },
    bot: { id: "bot-1" },
    trust: { loadAutoReviewPreference: async () => ({ enabled, skipApprovals }) },
  } as unknown as RunContext;
}

async function gate(command: string, extra: Record<string, unknown> = {}, ctx = context()) {
  const args = { command, ...extra };
  const mode = approvalModeFromPreference(await ctx.trust.loadAutoReviewPreference());
  const plan = await userComputerGate(ctx, false, SHELL, args, mode);
  return { plan, args };
}

function actions(args: Record<string, unknown>) {
  const block = buildApprovalAskBlock("effect-1", SHELL, args, []);
  return block.kind === "ask" ? block.actions?.map((action) => action.label) : undefined;
}

beforeEach(() => {
  upstream.plan = "allow";
  rules.read.mockReset().mockResolvedValue([]);
});

describe("userComputerGate", () => {
  it("keeps upstream's answer before the Space allows the computer, and for screen tools", async () => {
    upstream.plan = "deny";
    expect((await gate("ls")).plan).toBe("deny");
    upstream.plan = "allow";
    expect(
      await userComputerGate(context(), false, "user_computer_act", { app: "Notes" }, "never"),
    ).toBe("allow");
    expect(rules.read).not.toHaveBeenCalled();
    upstream.plan = "ask";
    expect((await gate("rm -rf build")).plan).toBe("ask");
    expect(rules.read).toHaveBeenCalledWith(expect.anything(), KEY);
  });

  it("refuses a blocked command in every mode, also before the Space allows the computer", async () => {
    rules.read.mockResolvedValue([
      rule(["git", "push"], "block", { cwd: "~/app", computer: "hosted" }),
    ]);
    for (const [plan, ctx] of [
      ["allow", context()],
      ["allow", context(true, true)],
      ["allow", context(false, true)],
      ["ask", context()],
    ] as const) {
      upstream.plan = plan;
      const { plan: decided, args } = await gate("bash -c 'git push --force'", {}, ctx);
      expect(decided).toBe("deny");
      expect(dozoCommandBlockRefusal(args)).toContain("blocked");
    }
    // A block wins over an allow rule, and over a command that only reads.
    upstream.plan = "allow";
    rules.read.mockResolvedValue([rule(["cat", ".env"], "block"), rule(["cat", ".env"])]);
    expect((await gate("cat .env")).plan).toBe("deny");
  });

  it("lets read-only commands joined by pipes go ahead, and asks about anything else", async () => {
    expect((await gate('ls /Applications | grep -iE "chrome|safari"')).plan).toBe("allow");
    expect((await gate("cat notes.txt | grep todo | wc -l")).plan).toBe("allow");
    expect(rules.read).toHaveBeenCalledWith(expect.anything(), KEY);
    for (const command of [
      "ls | sh",
      "ls | tee f",
      "uname -a 2>/dev/null || ver",
      "ls; ls | grep a",
      "ls |& cat",
    ])
      expect((await gate(command)).plan, command).toBe("ask");
  });

  it("offers Always allow for a single command only, never for a pipeline", async () => {
    const piped = (await gate("ls | sh")).args;
    expect(actions(piped)).toEqual(["Allow once", "Deny"]);
  });

  it("lets a command that only reads go ahead", async () => {
    expect((await gate("ls -la")).plan).toBe("allow");
    expect((await gate("grep -n TODO src/app.ts", { cwd: "~/app" })).plan).toBe("allow");
    expect(rules.read).toHaveBeenCalledTimes(2);
  });

  it("asks before a read-only command that touches a secret location", async () => {
    for (const command of [
      "cat .ssh/id_rsa",
      "cat .aws/credentials | grep -i key",
      "ls Library/Keychains",
      "cat /proc/self/environ",
      "cat Env:SECRET",
      "ls Env: | grep -i key",
      "find / -name .env | head",
      "grep -r key .",
      "tail -f log.txt",
    ])
      expect((await gate(command)).plan, command).toBe("ask");
    for (const command of [
      "uname -a",
      "ls",
      "pwd",
      "cat notes.txt",
      "ls Documents",
      "ls /Applications | grep -i brave",
    ])
      expect((await gate(command)).plan, command).toBe("allow");
  });

  it("asks before a read-only command run inside a secret folder", async () => {
    for (const [command, cwd] of [
      ["cat credentials", ".aws"],
      ["cat config", ".ssh"],
      ["cat known_hosts", "~/.ssh"],
      ["cat config", ".kube"],
      ["cat 'Local State'", "AppData/Local/Google/Chrome/User Data"],
      ["cat logins.json", "Library/Application Support/Firefox/Profiles/x"],
      ["ls", ".."],
      ["ls", "/etc"],
      ["ls", "C:\\Users"],
      ["ls", "AppData\\Local"],
      ["ls", "Env:"],
      ["cat 'Local/Google/Chrome/User Data/Local State'", "AppData."],
      ["cat x", "AppData. ./Local"],
      ["cat x", "Library..."],
      ["cat x", "Application Data"],
      ["cat x", "Local Settings/Application Data"],
      ["cat x", "AppData\\Local"],
      ["cat x", "Lib\u200Brary"],
      ["cat x", "Library\u202E"],
      ["cat x", "a\u0001b"],
    ] as const)
      expect((await gate(command, { cwd })).plan, `${command} in ${cwd}`).toBe("ask");
    for (const cwd of ["Documents", "", "~", " ~ ", "~/app", "src/app"])
      expect((await gate("ls", { cwd })).plan, cwd).toBe("allow");
  });

  it("asks before a command that changes something or reaches out", async () => {
    for (const command of ["rm -rf build", "curl https://example.com", "npm publish"])
      expect((await gate(command)).plan, command).toBe("ask");
  });

  it("asks before a command it cannot read, whatever rule allows its words", async () => {
    rules.read.mockResolvedValue([
      rule(["ls"], "allow_prefix"),
      rule(["ls"]),
      rule(["cat", "notes"]),
    ]);
    for (const command of [
      "ls; rm -rf ~",
      "ls && rm -rf ~",
      "cat notes | sh",
      "echo $(rm -rf ~)",
      "echo hi > ~/.zshrc",
      "PATH=/tmp ls",
      "\\ls",
      "ls *",
      "ls ~",
      "'l's",
    ])
      expect((await gate(command)).plan, command).toBe("ask");
  });

  it("lets a command the member always allows for this bot and folder go ahead", async () => {
    rules.read.mockResolvedValue([rule(["npm", "test"])]);
    expect((await gate("npm test", { cwd: " ~ " })).plan).toBe("allow");
    expect(rules.read).toHaveBeenCalledWith(expect.anything(), KEY);
    expect((await gate("npm test", { cwd: "~/app" })).plan).toBe("ask");
    expect((await gate("npm test --watch")).plan).toBe("ask");
  });

  it("lets a prefix rule allow the same words with more words that are not options", async () => {
    rules.read.mockResolvedValue([rule(["grep", "todo"], "allow_prefix", { cwd: "~/app" })]);
    expect((await gate("grep todo src", { cwd: "~/app" })).plan).toBe("allow");
    for (const command of ["grep todo --output=x", "grep todo src && rm x", "sudo grep todo x"])
      expect((await gate(command, { cwd: "~/app" })).plan, command).toBe("ask");
  });

  it("never lets a rule saved on the bot's computer allow a command on the member's own", async () => {
    rules.read.mockResolvedValue([rule(["rm", "-rf", "build"], "allow", { computer: "hosted" })]);
    expect((await gate("rm -rf build")).plan).toBe("ask");
  });

  it("keeps the Space-wide approval alone in Never ask", async () => {
    expect((await gate("rm -rf build", {}, context(true, true))).plan).toBe("allow");
    // A chat run in Auto still asks: no reviewer looks at its commands.
    expect((await gate("rm -rf build", {}, context(false, true))).plan).toBe("ask");
  });

  it("runs a routine's command unasked in Never ask, leaves it to the reviewer in Auto, and refuses a blocked one", async () => {
    upstream.plan = "real";
    const routine = {
      ...context(),
      run: { userId: "user-1", spaceId: "space-1", trigger: "routine" },
    };
    const decide = (command: string, mode: "never" | "auto", reviewer: boolean) =>
      userComputerGate(routine as RunContext, false, SHELL, { command }, mode, reviewer);
    expect(await decide("rm -rf build", "never", false)).toBe("allow");
    expect(await decide("rm -rf build", "auto", true)).toBe("judge");
    expect(await decide("rm -rf build", "auto", false)).toBe("ask");
    rules.read.mockResolvedValue([rule(["rm"], "block")]);
    expect(await decide("rm -rf build", "never", false)).toBe("deny");
    expect(await decide("rm -rf build", "auto", true)).toBe("deny");
  });
});

describe("buildApprovalAskBlock", () => {
  it("offers Always allow this command on a command asked about on its own", async () => {
    const { args } = await gate("npm test", { cwd: "~/app" });
    expect(actions(args)).toEqual(["Allow once", "Always allow this command", "Deny"]);
    const block = buildApprovalAskBlock("effect-1", SHELL, args, []);
    expect(block).toMatchObject({ text: "Run on your computer?", detail: "cd ~/app\nnpm test" });
  });

  it("offers only Allow once when the command cannot be a rule", async () => {
    expect(actions((await gate("ls && rm -rf build")).args)).toEqual(["Allow once", "Deny"]);
  });

  it("offers only Allow once when the card hides part of the command", async () => {
    const secret = "s3cret-token-value";
    const { args } = await gate(`npm run deploy --token=${secret}`);
    const block = buildApprovalAskBlock("effect-1", SHELL, args, [secret]);
    expect(block.kind === "ask" && block.actions?.map((action) => action.label)).toEqual([
      "Allow once",
      "Deny",
    ]);
    const long = (await gate(`npm run ${"a".repeat(5000)}`)).args;
    expect(actions(long)).toEqual(["Allow once", "Deny"]);
  });

  it("asks about every command on the bot's computer with the command card", () => {
    const args = { command: "npm test", cwd: "/work" };
    const block = buildApprovalAskBlock("effect-3", "shell", args, []);
    expect(block).toMatchObject({
      kind: "ask",
      approvalEffectId: "effect-3",
      text: "Run on the bot's computer?",
      detail: "cd /work\nnpm test",
      detailFormat: "code",
    });
    expect(block.kind === "ask" && block.actions?.map((action) => action.label)).toEqual([
      "Allow once",
      "Always allow this command",
      "Deny",
    ]);
    // An organization without permanent approvals, as the gate says it.
    const once = buildApprovalAskBlock("effect-5", "shell", args, [], { onceOnly: true });
    expect(once.kind === "ask" && once.actions?.map((action) => action.label)).toEqual([
      "Allow once",
      "Deny",
    ]);
    const chained = buildApprovalAskBlock("effect-4", "shell", { command: "ls; rm x" }, []);
    expect(chained.kind === "ask" && chained.actions?.map((action) => action.label)).toEqual([
      "Allow once",
      "Deny",
    ]);
  });

  it("keeps upstream's card for the Space's first approval and other tools", async () => {
    upstream.plan = "ask";
    const { args } = await gate("rm -rf build");
    expect(actions(args)).toEqual(["Allow in this space", "Deny"]);
    expect(
      buildApprovalAskBlock("effect-2", "send_email", { to: "a@example.com" }, []),
    ).toMatchObject({ kind: "ask" });
  });
});

it("refuses a browser script in the user's own browser, which no site's consent covers", async () => {
  expect(await userComputerGate(context(), false, "browser_run", { code: "1" }, "never")).toBe(
    "deny",
  );
});

describe("dozoCardArgs", () => {
  it("keeps a command's own question on the copy of its arguments that names the computer", async () => {
    const { args } = await gate("npm test");
    const shown = dozoCardArgs(args, { command: "npm test", computer: "Office" });
    expect(actions(shown)).toEqual(["Allow once", "Always allow this command", "Deny"]);
    expect(buildApprovalAskBlock("effect-1", SHELL, shown, [])).toMatchObject({
      text: "Run on Office?",
    });
    // The Space's first approval stays the Space's.
    const first = dozoCardArgs({ command: "npm test" }, { command: "npm test" });
    expect(actions(first)).toEqual(["Allow in this space", "Deny"]);
  });
});

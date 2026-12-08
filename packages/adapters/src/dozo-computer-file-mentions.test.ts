import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { FileMentionsDeps } from "./dozo-computer-file-mentions.js";
import {
  dozoComputerFileMentions,
  dozoFileMentionsJob,
  fileMentionsJobKey,
  filesToAttach,
  mentionedFilePaths,
} from "./dozo-computer-file-mentions.js";
import type { RunContext } from "./runs/assembly/run-context.js";
import { fakePrisma } from "./runs/executor/executor.test-support.js";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("mentionedFilePaths", () => {
  it("finds home, relative and bare paths, without trailing punctuation", () => {
    expect(
      mentionedFilePaths(
        "Saved to ~/reports/q3.pdf. The chart is `charts/sales.png`, notes in **notes.md**; see (./out/data.csv)!",
      ),
    ).toEqual(["~/reports/q3.pdf", "charts/sales.png", "notes.md", "./out/data.csv"]);
  });

  it("keeps the last extension of a dotted name and drops repeats", () => {
    expect(mentionedFilePaths("report.v2.pdf and again report.v2.pdf")).toEqual(["report.v2.pdf"]);
  });

  it("ignores links, addresses, code blocks and words that are not attachable files", () => {
    expect(
      mentionedFilePaths(
        [
          "Read https://example.com/files/guide.pdf or www.example.com/a.png.",
          "Mail ops@example.com, e.g. about version 1.2.",
          "```sh\ncat ~/secret/plan.pdf > out.txt\n```",
          "Hidden ~/.config/app.json, parent ../up.pdf, outside /tmp/x.pdf, a program ~/setup.exe.",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("stops at the limit", () => {
    expect(mentionedFilePaths("a.pdf b.pdf c.pdf", 2)).toEqual(["a.pdf", "b.pdf"]);
  });
});

describe("filesToAttach", () => {
  const disk = new Map([
    ["a.pdf", "%PDF"],
    ["dir/a.pdf", "%PDF again"],
    ["notes.txt", "token sk-live-123"],
    ["done.png", "png"],
    ["data.csv", "x,y"],
  ]);
  const read = vi.fn(async (filePath: string) => {
    const text = disk.get(filePath);
    if (text === undefined) throw new Error("ENOENT");
    return bytes(text);
  });

  it("keeps the files that exist, once per name, skipping attached names and redacted values", async () => {
    const files = await filesToAttach(
      ["missing.pdf", "a.pdf", "dir/a.pdf", "notes.txt", "done.png", "data.csv"],
      read,
      { names: ["done.png"], secrets: ["sk-live-123"] },
    );
    expect(files.map((file) => file.path)).toEqual(["a.pdf", "data.csv"]);
  });

  it("leaves text files out without reading them when the run's secrets are not known", async () => {
    read.mockClear();
    const files = await filesToAttach(["data.csv", "a.pdf"], read, { names: [], secrets: null });
    expect(files.map((file) => file.path)).toEqual(["a.pdf"]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("attaches at most the chat's per-message count", async () => {
    const paths = ["1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf"];
    const files = await filesToAttach(paths, async () => bytes("x"), { names: [], secrets: [] });
    expect(files).toHaveLength(4);
  });
});

/** A database with one completed run, its reply and its computer; artifacts and messages it posts stay. */
function world(
  options: { reply?: string; computer?: Record<string, unknown>; status?: string } = {},
) {
  const reply = options.reply ?? "Done: ~/out/report.pdf, chart.png, old.csv and gone.pdf.";
  const artifacts = [{ name: "old.csv", runId: "run-1" }];
  const posted: Array<Record<string, unknown>> = [];
  const run = {
    id: "run-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    threadId: "thread-1",
    thread: { groupId: null, memberUserId: null, helperBotId: null },
    sourceMessageId: null,
  };
  const prisma = fakePrisma({
    run: {
      findFirst: async () => ((options.status ?? "completed") === "completed" ? run : null),
      findUnique: async () => run,
    },
    computer: {
      findUnique: async () => ({
        id: "computer-1",
        homeKey: "home-1",
        kind: "docker",
        providerRef: "machine-1",
        state: "running",
        scope: "dedicated",
        size: "large",
        userId: "user-1",
        space: { computerSize: null, organization: null },
        ...options.computer,
      }),
    },
    message: {
      findMany: async () => [{ id: "message-1", blocks: [{ kind: "text", text: reply }] }],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        posted.push(data);
        return { id: `message-${posted.length + 1}` };
      },
    },
    artifact: {
      findMany: async () => artifacts.map(({ name }) => ({ name })),
      create: async ({ data }: { data: { name: string; runId: string } }) => {
        artifacts.push(data);
        return { id: `artifact-${artifacts.length}`, ...data };
      },
    },
    thread: { update: async () => ({ nextMessageSeq: 3, nextEventSeq: 8, spaceId: "space-1" }) },
    event: { create: async ({ data }: { data: { seq: number } }) => ({ seq: data.seq }) },
  }) as unknown as PrismaClient;
  const readFile = vi.fn(async (_ref: unknown, filePath: string) => {
    if (filePath.endsWith("gone.pdf")) throw new Error("ENOENT");
    return bytes(filePath);
  });
  let stored = 0;
  const deps: FileMentionsDeps = {
    prisma,
    sandbox: { readFile },
    artifacts: {
      put: vi.fn(async () => ({ id: `stored-${++stored}` })),
      remove: vi.fn(async () => undefined),
    } as unknown as FileMentionsDeps["artifacts"],
    events: { notify: vi.fn(async () => undefined), publishSpaceChange: async () => undefined },
  };
  return { deps, posted, readFile };
}

describe("the backup job", () => {
  const work = { runId: "run-1", computerId: "computer-1" };

  it("attaches each named file its running computer has once, and a second run writes nothing", async () => {
    const { deps, posted, readFile } = world();
    const job = dozoFileMentionsJob(deps);
    await job(work);
    expect(readFile.mock.calls.map(([, filePath]) => filePath)).toEqual([
      "/out/report.pdf",
      "chart.png",
      "gone.pdf",
    ]);
    expect(posted.map((message) => message.clientNonce)).toEqual([
      "dozo-file-mention:run-1:~/out/report.pdf",
      "dozo-file-mention:run-1:chart.png",
    ]);
    expect(posted[0]).toMatchObject({
      threadId: "thread-1",
      role: "bot",
      blocks: [expect.objectContaining({ kind: "file", name: "report.pdf" })],
    });
    expect(deps.events.notify).toHaveBeenCalledWith("thread-1", 7);
    await job(work);
    expect(posted).toHaveLength(2);
  });

  it("keeps going when one file cannot be stored", async () => {
    const { deps, posted } = world();
    vi.mocked(deps.artifacts.put).mockRejectedValueOnce(new Error("store down"));
    await dozoFileMentionsJob(deps)(work);
    expect(posted.map((message) => message.clientNonce)).toEqual([
      "dozo-file-mention:run-1:chart.png",
    ]);
  });

  it.each([
    ["a stopped computer", { computer: { state: "stopped" } }],
    ["the user's own machine", { computer: { kind: "desktop" } }],
    ["a run that is not completed", { status: "running" }],
    ["a reply that names no file", { reply: "All done." }],
  ])("reads nothing for %s", async (_label, options) => {
    const { deps, readFile } = world(options);
    await dozoFileMentionsJob(deps)(work);
    expect(readFile).not.toHaveBeenCalled();
  });
});

describe("dozoComputerFileMentions", () => {
  const replyBlocks = [{ kind: "text" as const, text: "Saved report.pdf" }];
  function runContext(change: Record<string, unknown> = {}) {
    const { deps } = world();
    const jobs = {
      enqueueIn: vi.fn(async () => undefined),
      enqueue: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    const ctx = {
      deps: { ...deps, jobs },
      run: { id: "run-1", trigger: "user" },
      bot: { id: "bot-1", computer: { id: "computer-1", kind: "docker" } },
      source: { messagingChannelRun: false },
      state: { reply: { publishedMidTurnUserMessage: false } },
      secrets: [],
      ...change,
    } as unknown as RunContext;
    return { ctx, deps, jobs };
  }

  it.each([
    ["has no computer", { bot: { id: "bot-1", computer: null } }],
    ["runs on the user's own machine", { bot: { id: "bot-1", computer: { kind: "desktop" } } }],
    ["has no file store", { deps: {} }],
    ["is a background task", { run: { trigger: "tickets" } }],
    ["is a helper", { run: { trigger: "helper" } }],
    ["answers another bot", { run: { trigger: "bot_message" } }],
    ["answers in a messaging app", { source: { messagingChannelRun: true } }],
  ])("adds nothing for a run that %s", (_label, change) => {
    expect(dozoComputerFileMentions(runContext(change).ctx, replyBlocks)).toBeUndefined();
  });

  it("adds nothing when no message of the run can name a file", () => {
    const { ctx } = runContext();
    expect(dozoComputerFileMentions(ctx, [{ kind: "text", text: "All done." }])).toBeUndefined();
    const midTurn = runContext({ state: { reply: { publishedMidTurnUserMessage: true } } }).ctx;
    expect(dozoComputerFileMentions(midTurn, [])).toBeDefined();
  });

  it("records the backup job in the completion's transaction, then removes it once attached", async () => {
    const { ctx, jobs } = runContext();
    const files = dozoComputerFileMentions(ctx, replyBlocks);
    const tx = {};
    await files?.finalize.dozoInTransaction(tx as never);
    expect(jobs.enqueueIn).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        name: "chat.file-mentions",
        payload: { runId: "run-1", computerId: "computer-1" },
        replaceKey: fileMentionsJobKey("run-1"),
      }),
    );
    const [, job] = jobs.enqueueIn.mock.calls[0] as unknown as [unknown, { availableAt: Date }];
    expect(job.availableAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    let started: Promise<void> | undefined;
    files?.start((work) => {
      started = work;
    });
    await started;
    expect(jobs.cancel).toHaveBeenCalledWith(fileMentionsJobKey("run-1"));
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("moves the backup job to now when the attempt fails, in the background", async () => {
    const { ctx, deps, jobs } = runContext();
    vi.spyOn(deps.prisma.run, "findFirst").mockRejectedValueOnce(new Error("database down"));
    dozoComputerFileMentions(ctx, replyBlocks)?.start();
    await vi.waitFor(() =>
      expect(jobs.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ replaceKey: fileMentionsJobKey("run-1") }),
      ),
    );
    expect(jobs.cancel).not.toHaveBeenCalled();
  });
});

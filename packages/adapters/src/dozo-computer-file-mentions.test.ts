import { describe, expect, it, vi } from "vitest";
import {
  dozoComputerFilesAfterRun,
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
  it("keeps the files that exist, once per name, skipping attached names and redacted values", async () => {
    const disk = new Map([
      ["a.pdf", "%PDF"],
      ["dir/a.pdf", "%PDF again"],
      ["notes.txt", "token sk-live-123"],
      ["done.png", "png"],
      ["data.csv", "x,y"],
    ]);
    const read = async (filePath: string) => {
      const text = disk.get(filePath);
      if (text === undefined) throw new Error("ENOENT");
      return bytes(text);
    };
    const files = await filesToAttach(
      ["missing.pdf", "a.pdf", "dir/a.pdf", "notes.txt", "done.png", "data.csv"],
      read,
      { names: ["done.png"], secrets: ["sk-live-123"] },
    );
    expect(files.map((file) => file.path)).toEqual(["a.pdf", "data.csv"]);
  });

  it("attaches at most the chat's per-message count", async () => {
    const paths = ["1.pdf", "2.pdf", "3.pdf", "4.pdf", "5.pdf"];
    const files = await filesToAttach(paths, async () => bytes("x"), { names: [], secrets: [] });
    expect(files).toHaveLength(4);
  });
});

describe("dozoComputerFilesAfterRun", () => {
  const reply = "Done: ~/out/report.pdf, chart.png, old.csv and gone.pdf.";
  function runContext(overrides: { replies?: () => Promise<unknown[]> } = {}) {
    const posted: Array<Record<string, unknown>> = [];
    const readFile = vi.fn(async (_ref: unknown, filePath: string) => {
      if (filePath.endsWith("gone.pdf")) throw new Error("ENOENT");
      return bytes(filePath);
    });
    // The second stored file fails, so only the first is posted.
    const put = vi
      .fn()
      .mockResolvedValueOnce({ id: "stored-1" })
      .mockRejectedValueOnce(new Error("store down"));
    const notify = vi.fn(async () => undefined);
    const prisma = fakePrisma({
      message: {
        findMany:
          overrides.replies ??
          (async () => [{ id: "message-1", blocks: [{ kind: "text", text: reply }] }]),
        create: async ({ data }: { data: Record<string, unknown> }) => {
          posted.push(data);
          return { id: "message-2" };
        },
      },
      artifact: {
        findMany: async () => [{ name: "old.csv" }],
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: "artifact-1",
          ...data,
        }),
      },
      thread: { update: async () => ({ nextMessageSeq: 3, nextEventSeq: 8, spaceId: "space-1" }) },
      event: { create: async ({ data }: { data: { seq: number } }) => ({ seq: data.seq }) },
    });
    const ctx = {
      deps: {
        prisma,
        artifacts: { put, remove: async () => undefined },
        sandbox: { readFile },
        events: { notify, publishSpaceChange: async () => undefined },
      },
      run: {
        id: "run-1",
        spaceId: "space-1",
        userId: "user-1",
        threadId: "thread-1",
        trigger: "user",
      },
      bot: { id: "bot-1" },
      thread: { groupId: null },
      source: { messagingChannelRun: false },
      secrets: [],
      computer: {
        mode: "own",
        lazy: { ready: { providerRef: "computer-1" } },
      },
    } as unknown as RunContext;
    return { ctx, posted, readFile, put, notify };
  }
  async function finish(ctx: RunContext) {
    let work: Promise<void> | undefined;
    dozoComputerFilesAfterRun(ctx, (started) => {
      work = started;
    });
    await work;
  }

  it("posts each file the reply names that the computer has, then signals the chat", async () => {
    const { ctx, posted, readFile, put, notify } = runContext();
    await finish(ctx);
    expect(readFile.mock.calls.map(([, filePath]) => filePath)).toEqual([
      "/out/report.pdf",
      "chart.png",
      "gone.pdf",
    ]);
    expect(put.mock.calls.map(([file]) => file.name)).toEqual(["report.pdf", "chart.png"]);
    expect(posted).toEqual([
      expect.objectContaining({
        threadId: "thread-1",
        role: "bot",
        blocks: [expect.objectContaining({ kind: "file", name: "report.pdf" })],
        clientNonce: "dozo-file-mention:run-1:~/out/report.pdf",
      }),
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("thread-1", 7);
  });

  it("stops when the reply names no file", async () => {
    const { ctx, readFile } = runContext({ replies: async () => [{ id: "m", blocks: [] }] });
    await finish(ctx);
    expect(readFile).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>]>([
    ["did not use its computer", { computer: { mode: "own", lazy: {} } }],
    [
      "ran on the user's own device",
      { computer: { mode: "own", lazy: { ready: {} }, hostEnvironment: {} } },
    ],
    ["has no file store", { deps: {} }],
    ["is a background task", { run: { trigger: "tickets" } }],
    ["is a helper", { run: { trigger: "helper" } }],
    ["answers another bot", { run: { trigger: "bot_message" } }],
    ["answers in a messaging app", { source: { messagingChannelRun: true } }],
  ])("does nothing for a run that %s", (_label, change) => {
    const start = vi.fn();
    const ctx = { ...runContext().ctx, ...change } as unknown as RunContext;
    dozoComputerFilesAfterRun(ctx, start);
    expect(start).not.toHaveBeenCalled();
  });

  it("starts in the background, where a failure stays", async () => {
    const replies = vi.fn(async () => {
      throw new Error("database down");
    });
    dozoComputerFilesAfterRun(runContext({ replies }).ctx);
    await vi.waitFor(() => expect(replies).toHaveBeenCalled());
  });
});

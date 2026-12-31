import { randomBytes } from "node:crypto";
import { Duplex, Readable, Writable } from "node:stream";
import { bufferedCommandOutputLimit } from "@rakazo/core/dozo-sandbox-output-limit";
import { resolveSupervisorToken } from "@rakazo/core/node/secrets-guard";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandOutputTooLargeError, commandOutputSink } from "./dozo-command-output.js";

// Runs on the branded tree only: exec.ts and the exec route reach the sink through anchored brand
// rules. The Docker double follows computer-command-identity.test.ts.

const mock = vi.hoisted(() => ({
  exec: vi.fn(),
  inspect: vi.fn(),
}));
vi.mock("dockerode", () => ({
  default: class {
    getContainer() {
      return mock;
    }
  },
}));

import { runContainerCommand } from "./exec.js";
import { supervisorApp } from "./index.js";

function frame(stream: "stdout" | "stderr", data: Buffer | string): Buffer {
  const payload = Buffer.from(data);
  const header = Buffer.alloc(8);
  header[0] = stream === "stderr" ? 2 : 1;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

const nothingToWrite = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});

/** The next exec on the double: the given frames out of Docker, then the exit code. */
function answerWith(frames: Iterable<Buffer> | AsyncIterable<Buffer>, exitCode = 0) {
  mock.exec.mockImplementationOnce(async () => ({
    start: async () => Duplex.from({ readable: Readable.from(frames), writable: nothingToWrite }),
    inspect: async () => ({ ExitCode: exitCode }),
  }));
}

/** A computer that exits 124 and never wrote its completion marker, so the timeout is real. */
function timesOutAfter(frames: Buffer[]) {
  answerWith(frames, 124);
  answerWith([], 1);
}

function request(path: string, init: { method?: string; body?: unknown } = {}) {
  return supervisorApp.request(path, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${resolveSupervisorToken(process.env)}`,
      "content-type": "application/json",
      "x-rakazo-bot-id": "bot",
      "x-rakazo-space-id": "space",
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

beforeEach(() => {
  mock.exec.mockReset();
  mock.inspect.mockReset();
  Object.assign(mock, { id: "computer", stats: vi.fn().mockResolvedValue({}) });
  mock.inspect.mockResolvedValue({
    Config: {
      Labels: { "rakazo.managed": "true", "rakazo.botId": "bot", "rakazo.spaceId": "space" },
    },
    State: { Running: true, StartedAt: "2026-01-01T00:00:00Z" },
    HostConfig: {},
  });
});

describe("commandOutputSink", () => {
  it("returns a command's output whole when it fits", () => {
    const content = randomBytes(100_000).toString("base64");
    const sink = commandOutputSink(1_000_000);
    for (let at = 0; at < content.length; at += 16_384) {
      sink.push(frame("stdout", content.slice(at, at + 16_384)));
    }
    expect(sink.result().stdout).toBe(content);
  });

  it("fails, never cuts, a command whose output passes the limit", () => {
    const sink = commandOutputSink(100);
    for (let part = 0; part < 5; part += 1) sink.push(frame("stdout", "x".repeat(30)));
    expect(() => sink.result()).toThrow(CommandOutputTooLargeError);
  });

  it("falls back to the floor for an upload size it cannot read", () => {
    vi.stubEnv("MAX_UPLOAD_SIZE_MB", "10.5");
    try {
      const sink = commandOutputSink();
      sink.push(frame("stdout", "ok"));
      expect(sink.result().stdout).toBe("ok");
      const over = commandOutputSink();
      over.push(frame("stdout", "x".repeat(bufferedCommandOutputLimit(0) + 1)));
      expect(() => over.result()).toThrow(CommandOutputTooLargeError);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("a command that is not streamed", () => {
  it("keeps the timeout note upstream adds after its output", async () => {
    timesOutAfter([frame("stderr", "partial")]);
    const result = await runContainerCommand(mock as never, ["sleep", "9"], { timeoutMs: 1000 });
    expect(result).toEqual({
      stdout: "",
      stderr: "partial\ncommand timed out after 1000 ms\n",
      code: 124,
    });
  });
});

describe("a file read, which is not streamed", () => {
  const read = () => request("/computers/computer/files?path=a.bin&mode=read");

  it("returns a file under the limit byte for byte", async () => {
    const file = randomBytes(3 * 1024 * 1024);
    const base64 = file.toString("base64");
    answerWith(
      Array.from({ length: Math.ceil(base64.length / 16_384) }, (_, i) =>
        frame("stdout", base64.slice(i * 16_384, (i + 1) * 16_384)),
      ),
    );
    const response = await read();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { content: string };
    expect(Buffer.from(body.content, "base64").equals(file)).toBe(true);
  });

  it("rejects a file exceeding the caller's byte limit and sends no part of it", async () => {
    answerWith([], 42);
    const response = await request("/computers/computer/files?path=a.bin&mode=read&maxBytes=3");
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "computer file exceeds 3 bytes" });
  });

  it("rejects oversized helper output even when the upload allowance is larger", async () => {
    // A default read accepts 12 MiB before base64 encoding, plus room for Docker frame headers.
    const limit = bufferedCommandOutputLimit(0);
    const piece = "A".repeat(1024 * 1024);
    answerWith(
      (function* () {
        for (let sent = 0; sent <= limit; sent += piece.length) yield frame("stdout", piece);
      })(),
    );
    const response = await read();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: `command output exceeds ${limit} bytes` });
  });
});

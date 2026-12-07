import { afterEach, describe, expect, it, vi } from "vitest";
import { computerLimitsLine } from "./dozo-computer-limits.js";
import { loadComputerInstructions } from "./runs/assembly/run-assembly-capabilities.js";
import { dockerComputerToolInstruction } from "./runs/assembly/run-instructions.prompt.js";

afterEach(() => vi.unstubAllEnvs());

describe("computerLimitsLine", () => {
  it("names the vCPUs and memory the operator sets for the plan's size", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2.5,standard=1:1");
    expect(computerLimitsLine("docker", { size: "large" })).toContain(
      "2 vCPUs and 2.5 GB of memory",
    );
    expect(computerLimitsLine("docker", { size: "standard" })).toContain("1 vCPU and 1 GB");
  });

  it("reads the running stretch's size, not a plan change that waits for the next start", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "standard=1:1,large=2:2");
    const since = new Date("2026-01-01T00:00:00Z");
    const running = { size: "large", runningSize: "standard", runningSince: since };
    expect(computerLimitsLine("docker", { ...running, runningSizeSince: since })).toContain("1 GB");
    expect(computerLimitsLine("docker", { ...running, runningSizeSince: new Date(0) })).toContain(
      "2 GB",
    );
    expect(
      computerLimitsLine("docker", { ...running, runningSizeSince: since, runningSince: null }),
    ).toContain("2 GB");
  });

  it("writes nothing where the size's machine is unknown", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2");
    expect(computerLimitsLine("docker", { size: "xlarge" })).toBe("");
    expect(computerLimitsLine("docker", { size: "unknown" })).toBe("");
    expect(computerLimitsLine("docker", { size: null })).toBe("");
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "");
    expect(computerLimitsLine("docker", { size: "large" })).toBe("");
  });

  it("writes nothing for a provider that declares no sizes", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2");
    expect(computerLimitsLine("e2b", { size: "large" })).toBe("");
  });
});

describe("the computer instruction of a run", () => {
  it("carries the limits of the computer's size", async () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2");
    const hold = { deps: {}, takeover: { heldForTakeover: false } } as never;
    const parts = {
      records: { bot: { id: "bot-1" } },
      connected: { context: { signal: new AbortController().signal } },
      computer: {
        computerAvailable: true,
      computerKind: "docker",
        computerMode: "dedicated",
        graphical: true,
        storedComputer: { id: "c1", homeKey: "bot-1", size: "large" },
      },
      capabilities: { disabledBuiltinTools: new Set<string>(), graphicalToolsAllowed: true },
      tools: { tools: [{ name: "shell" }] },
    } as never;
    const { computerInstruction } = await loadComputerInstructions(hold, parts);
    expect(computerInstruction).toContain("This computer has 2 vCPUs and 2 GB of memory");
    expect(computerInstruction).toContain("Node.js");
  });
});

describe("the image's tools in the docker computer instruction", () => {
  it("lists what the image carries and promises nothing to other providers", () => {
    const text = dockerComputerToolInstruction("docker") ?? "";
    for (const tool of ["Node.js", "npm i -g", "ffmpeg", "tesseract", "LibreOffice"]) {
      expect(text).toContain(tool);
    }
    expect(text).toContain("no sudo");
    for (const kind of ["e2b", "desktop", "local"]) {
      expect(dockerComputerToolInstruction(kind)).toBeUndefined();
    }
  });
});

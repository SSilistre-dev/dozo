import { afterEach, describe, expect, it, vi } from "vitest";
import { dockerComputerToolInstruction } from "./runs/assembly/run-instructions.prompt.js";
import { computerLimitsLine } from "./dozo-computer-limits.js";

afterEach(() => vi.unstubAllEnvs());

describe("computerLimitsLine", () => {
  it("names the vCPUs and memory the operator sets for the plan's size", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2.5,standard=1:1");
    expect(computerLimitsLine("docker", "large")).toContain("2 vCPUs and 2.5 GB of memory");
    expect(computerLimitsLine("docker", "standard")).toContain("1 vCPU and 1 GB");
  });

  it("writes nothing where the size's machine is unknown", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2");
    expect(computerLimitsLine("docker", "xlarge")).toBe("");
    expect(computerLimitsLine("docker", "unknown")).toBe("");
    expect(computerLimitsLine("docker", null)).toBe("");
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "");
    expect(computerLimitsLine("docker", "large")).toBe("");
  });

  it("writes nothing for a provider that declares no sizes", () => {
    vi.stubEnv("RAKAZO_COMPUTER_SIZES", "large=2:2");
    expect(computerLimitsLine("e2b", "large")).toBe("");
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

import { afterEach, describe, expect, it, vi } from "vitest";
import { setupStages, supervisorStages } from "./dozo-computer-stages.js";
import { DockerSandboxProvider } from "./providers/computer/docker/docker-sandbox.js";

describe("supervisorStages", () => {
  it("keeps the numeric durations a supervisor reports", () => {
    expect(supervisorStages({ lockWaitMs: 3, createMs: 120.4 })).toEqual({
      stagesMs: { lockWaitMs: 3, createMs: 120 },
    });
  });

  it("reports nothing for an older supervisor's answer or a malformed one", () => {
    expect(supervisorStages(undefined)).toEqual({});
    expect(supervisorStages("fast")).toEqual({});
    expect(supervisorStages([1, 2])).toEqual({});
    expect(supervisorStages({ createMs: "slow", startMs: -1, networkMs: Number.NaN })).toEqual({});
  });

  it("leaves out only the malformed entries", () => {
    expect(supervisorStages({ createMs: 5, startMs: "x" })).toEqual({ stagesMs: { createMs: 5 } });
  });
});

describe("setupStages", () => {
  it("times each step from the last one and adds a step that ran again", () => {
    let clock = 0;
    const stages = setupStages(() => clock);
    stages.restart();
    clock = 10;
    stages.lap("homeCheckMs");
    clock = 15;
    stages.lap("restoreMs");
    stages.restart();
    clock = 20;
    stages.lap("homeCheckMs");
    expect(stages.fields({})).toEqual({ homeCheckMs: 15, restoreMs: 5 });
  });

  it("names the supervisor's steps beside its own", () => {
    const stages = setupStages(() => 0);
    expect(stages.fields({ stagesMs: { createMs: 7 } })).toEqual({ "supervisor.createMs": 7 });
  });
});

describe("a computer start answered by a supervisor", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function provisionWith(answer: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(answer), { status: 200 })),
    );
    return new DockerSandboxProvider("http://supervisor.test", "token").provision(
      { botId: "bot", homePath: "/home" },
      { spaceId: "space", signal: new AbortController().signal } as never,
    );
  }

  it("carries the stage durations on the computer reference", async () => {
    const ref = await provisionWith({ id: "c1", resumed: true, stagesMs: { startMs: 900 } });
    expect(ref).toMatchObject({ providerRef: "c1", fresh: false, stagesMs: { startMs: 900 } });
  });

  it("starts as before with an older supervisor that sends none", async () => {
    const ref = await provisionWith({ id: "c1", resumed: false });
    expect(ref).toEqual({ id: "c1", botId: "bot", kind: "docker", providerRef: "c1", fresh: true });
  });
});

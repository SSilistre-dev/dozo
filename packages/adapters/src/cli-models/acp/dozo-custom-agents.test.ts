import { describe, expect, it } from "vitest";
import { pickLoginEnv } from "../dozo-agent-rpc.js";
import { customAgentRefusal } from "./dozo-custom-agents.js";

const agent = { name: "My agent", command: "my-agent", args: ["acp"], envNames: ["MY_API_KEY"] };

describe("a person's own agent", () => {
  it("takes a program name or a full path", () => {
    expect(customAgentRefusal(agent)).toBeUndefined();
    expect(customAgentRefusal({ ...agent, command: "/opt/agents/bin/my-agent" })).toBeUndefined();
  });

  it("refuses any other command", () => {
    for (const command of [
      "bin/my-agent",
      "./my-agent",
      "~/my-agent",
      "my agent",
      "/opt/../bin/sh",
      "/opt//my-agent",
      "my-agent; rm -rf ~",
    ])
      expect(customAgentRefusal({ ...agent, command })).toMatch(/program name/);
  });

  it("refuses a name or an argument that is not one line", () => {
    expect(customAgentRefusal({ ...agent, name: "My\nagent" })).toBeDefined();
    expect(customAgentRefusal({ ...agent, name: "  " })).toBeDefined();
    expect(customAgentRefusal({ ...agent, args: ["acp", "a\u0000b"] })).toMatch(/arguments/);
    expect(customAgentRefusal({ ...agent, args: ["--x\nrm"] })).toMatch(/arguments/);
  });

  it("refuses a variable the agent's environment sets, a repeated one or a bad name", () => {
    expect(customAgentRefusal({ ...agent, envNames: ["PATH"] })).toBe(
      "Dozo sets PATH for the agent itself.",
    );
    expect(customAgentRefusal({ ...agent, envNames: ["A_KEY", "A_KEY"] })).toMatch(/each once/);
    expect(customAgentRefusal({ ...agent, envNames: ["my-key"] })).toMatch(/each once/);
  });
});

describe("the login shell's variables", () => {
  it("reads only the listed ones after the marker, values with = and newlines included", () => {
    const output =
      "profile says __DOZO_ENV__\n__DOZO_ENV__A_KEY=x=y\u0000HOME=/h\u0000B=line\nnext\u0000";
    expect(pickLoginEnv(output, ["A_KEY", "B", "MISSING"])).toEqual({
      A_KEY: "x=y",
      B: "line\nnext",
    });
  });

  it("reads nothing without the marker", () => {
    expect(pickLoginEnv("A_KEY=x\u0000", ["A_KEY"])).toEqual({});
  });
});

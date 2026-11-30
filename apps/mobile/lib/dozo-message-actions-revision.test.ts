import type { DozoRevisable } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";

vi.mock("./query/query", () => ({ rpcQuery: vi.fn() }));

import { confirmedFor, earlierRemoves, isNamed } from "./dozo-message-actions-revision";

const base: DozoRevisable = { editMessageId: null, regenerateMessageId: null };

describe("confirmedFor", () => {
  it("confirms nothing without the server's counts", () => {
    expect(confirmedFor(undefined, "m1")).toBeUndefined();
    expect(confirmedFor(base, "m1")).toBeUndefined();
  });

  it("sends back the count the server named and the chat's newest message", () => {
    const revisable = { ...base, removedCounts: { m1: 4 }, lastMessageId: "m9" };
    expect(confirmedFor(revisable, "m1")).toEqual({ removes: 4, lastMessageId: "m9" });
  });

  it("confirms no removal for a message the counts do not name, and no newest message", () => {
    expect(confirmedFor({ ...base, removedCounts: { m1: 4 } }, "m2")).toEqual({
      removes: 0,
      lastMessageId: null,
    });
  });
});

describe("isNamed", () => {
  const revisable: DozoRevisable = {
    editMessageId: "e2",
    regenerateMessageId: "r2",
    earlierEditMessageIds: ["e1"],
    earlierRegenerateMessageIds: ["r1"],
  };

  it("accepts the last message and the earlier ones of the same kind only", () => {
    expect(isNamed(revisable, "edit", "e2")).toBe(true);
    expect(isNamed(revisable, "edit", "e1")).toBe(true);
    expect(isNamed(revisable, "edit", "r1")).toBe(false);
    expect(isNamed(revisable, "regenerate", "r2")).toBe(true);
    expect(isNamed(revisable, "regenerate", "r1")).toBe(true);
    expect(isNamed(revisable, "regenerate", "e1")).toBe(false);
  });

  it("names only the last message while the server lists no earlier ones", () => {
    expect(isNamed(base, "edit", "e1")).toBe(false);
    expect(isNamed(base, "regenerate", "r1")).toBe(false);
  });
});

describe("earlierRemoves", () => {
  const revisable: DozoRevisable = {
    ...base,
    earlierEditMessageIds: ["e1", "e0"],
    earlierRegenerateMessageIds: ["r1"],
    removedCounts: { e1: 3 },
  };

  it("counts what an earlier message removes, by kind", () => {
    expect(earlierRemoves(revisable, "edit", "e1")).toBe(3);
    expect(earlierRemoves(revisable, "regenerate", "r1")).toBe(0);
  });

  it("counts zero when the server named the message but gave no counts", () => {
    expect(earlierRemoves({ ...revisable, removedCounts: undefined }, "edit", "e0")).toBe(0);
  });

  it("is null for a message that is not an earlier one", () => {
    expect(earlierRemoves(revisable, "edit", "r1")).toBeNull();
    expect(earlierRemoves(base, "edit", "e1")).toBeNull();
    expect(earlierRemoves(undefined, "regenerate", "r1")).toBeNull();
  });
});

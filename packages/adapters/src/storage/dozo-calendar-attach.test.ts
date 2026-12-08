import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { computerTools } from "../tools/builtin-computer.tool-definition.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

const calendar = new TextEncoder().encode(
  "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Hotel\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
);
const reachedStorage = new Error("reached storage");

function attach(filePath: string, bytes: Uint8Array, name?: string) {
  const put = vi.fn().mockRejectedValue(reachedStorage);
  const result = attachWorkspaceFileToThread(
    {
      prisma: { run: { findUnique: vi.fn(async () => null) } } as unknown as PrismaClient,
      artifacts: { put } as unknown as ArtifactStore,
    },
    { spaceId: "s", userId: "u", botId: "b", runId: "r", filePath, bytes, operationId: "op", name },
  );
  return { put, result };
}

describe("a bot attaching a calendar file", () => {
  it("stores an .ics file as text/calendar under a name that ends in .ics", async () => {
    const { put, result } = attach("booking/hotel.ics", calendar, "Hotel reservation");
    await expect(result).rejects.toBe(reachedStorage);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Hotel reservation.ics", mimeType: "text/calendar" }),
      expect.anything(),
    );
  });

  it.each([
    ["HTML", new TextEncoder().encode("<html><script>1</script></html>")],
    ["a binary file", new Uint8Array([0, 1, 2, 3, 0xff, 0xfe])],
  ])("refuses %s named .ics before storage", async (_label, bytes) => {
    const { put, result } = attach("evil.ics", bytes);
    await expect(result).rejects.toThrow(/not a calendar|not valid text/);
    expect(put).not.toHaveBeenCalled();
  });
});

describe("the attach_file tool description", () => {
  it("tells the bot it can send a calendar event as an .ics file", () => {
    const tool = computerTools.find((definition) => definition.name === "attach_file");
    expect(tool?.description).toContain(".ics");
  });
});

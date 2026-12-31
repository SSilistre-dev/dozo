import { ATTACHMENT_PLAIN_TEXT_EXTENSIONS, DOZO_FILE_EXTENSIONS } from "@rakazo/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { downloadArtifactBytes, downloadBlob } from "../pages/artifact-open";
import { attachmentPickerAccept } from "./attachment-picker-accept";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("offers every supported extension once and keeps Android's document picker unrestricted", () => {
  const accepted = attachmentPickerAccept("Linux Chrome").split(",");
  expect(new Set(accepted).size).toBe(accepted.length);
  expect(accepted).toEqual(
    expect.arrayContaining([
      ...ATTACHMENT_PLAIN_TEXT_EXTENSIONS,
      ...DOZO_FILE_EXTENSIONS,
      ".tsv",
      ".epub",
      "application/pdf",
    ]),
  );
  expect(accepted).not.toContain(".docm");
  expect(attachmentPickerAccept("Linux; Android 17")).toBe("*/*");
});

it.each([
  ["code.js", "text/javascript", "text/plain; charset=utf-8"],
  ["data.xml", "application/xml; charset=utf-8", "text/plain; charset=utf-8"],
  ["image.svg", "image/svg+xml; charset=utf-8", "application/octet-stream"],
  ["book.epub", "application/epub+zip", "application/epub+zip"],
])("downloads %s with safe metadata and the original bytes", async (name, type, safeType) => {
  vi.useFakeTimers();
  const anchor = { click: vi.fn(), href: "", download: "" };
  vi.stubGlobal("document", { createElement: () => anchor });
  vi.stubGlobal("window", { setTimeout });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const bytes = new Uint8Array([1, 2, 3]);
  downloadArtifactBytes(name, type, bytes);
  downloadBlob(name, new Blob([bytes], { type }));
  expect(anchor.click).toHaveBeenCalledTimes(2);
  expect(anchor.download).toBe(name);
  expect(anchor.href).toBe("blob:local");
  expect(create).toHaveBeenCalledTimes(2);
  for (const [value] of create.mock.calls) {
    expect(value).toBeInstanceOf(Blob);
    const blob = value as Blob;
    expect(blob.type).toBe(safeType);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  }
  vi.runAllTimers();
  expect(revoke).toHaveBeenCalledTimes(2);
});

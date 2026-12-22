// @vitest-environment jsdom

import type { ThreadMessage } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PendingSend } from "./dozo-pending-send";
import {
  pendingArtifactSrc,
  pendingSendAttachments,
  usePendingSendPictures,
  withoutSendingAttachments,
  withPendingSends,
} from "./dozo-pending-send";

const photo = new File(["p"], "beach.jpg", { type: "image/jpeg" });
const report = new File(["r".repeat(2048)], "report.pdf", { type: "application/pdf" });
const unknown = new File(["u"], "notes.weird", { type: "application/x-weird" });

let urls = 0;
beforeEach(() => {
  urls = 0;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:local/${++urls}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

function send(overrides: Partial<PendingSend> = {}): PendingSend {
  return {
    state: "pending",
    threadKey: "bot-1",
    clientNonce: "n1",
    text: "",
    afterSeq: -1,
    attachments: pendingSendAttachments([
      { id: "a1", file: photo, previewUrl: "blob:composer/1" },
      { id: "a2", file: report },
    ]),
    ...overrides,
  } as PendingSend;
}

it("shows a send's files in its message at once, a picture from the device", () => {
  const [message] = withPendingSends([], [send({ text: "look" })], "bot-1", "t1", "me");
  expect(message?.blocks).toEqual([
    { kind: "text", text: "look" },
    {
      kind: "image",
      artifactId: "pending:blob:local/1",
      mimeType: "image/jpeg",
      name: "beach.jpg",
    },
    {
      kind: "file",
      artifactId: "pending:a2",
      mimeType: "application/pdf",
      name: "report.pdf",
      size: 2048,
    },
  ]);
  expect(pendingArtifactSrc("pending:blob:local/1")).toBe("blob:local/1");
  expect(pendingArtifactSrc("pending:a2")).toBeNull();
  expect(pendingArtifactSrc("artifact-1")).toBeNull();
});

it("shows only the files of a send without words, an unknown type as reported", () => {
  const [message] = withPendingSends([], [send()], "bot-1", "t1", "me");
  expect(message?.blocks.map((block) => block.kind)).toEqual(["image", "file"]);
  expect(pendingSendAttachments([{ id: "a3", file: unknown }])[0]?.mimeType).toBe(
    "application/x-weird",
  );
});

it("leaves a text send and a chat with nothing pending as upstream shows them", () => {
  const messages: ThreadMessage[] = [];
  expect(withPendingSends(messages, [], "bot-1", "t1", "me")).toBe(messages);
  const [message] = withPendingSends(
    [],
    [{ state: "pending", threadKey: "bot-1", clientNonce: "n2", text: "hi", afterSeq: -1 }],
    "bot-1",
    "t1",
    "me",
  );
  expect(message?.blocks).toEqual([{ kind: "text", text: "hi" }]);
});

it("takes the files of a send in flight out of the composer and gives them back after it", () => {
  const files = [{ id: "a1" }, { id: "a2" }, { id: "a3" }];
  expect(withoutSendingAttachments(files, [send()])).toEqual([{ id: "a3" }]);
  expect(withoutSendingAttachments(files, [send({ state: "accepted", acceptedSeq: 4 })])).toBe(
    files,
  );
  expect(withoutSendingAttachments(files, [send({ attachments: undefined })])).toBe(files);
});

it("releases a send's pictures once it is gone, and the rest when the chat closes", () => {
  let current: PendingSend[] = [
    send(),
    send({ clientNonce: "n2" }),
    send({ clientNonce: "n3", text: "hi", attachments: undefined }),
  ];
  function Harness() {
    usePendingSendPictures(current);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  current = current.slice(1);
  act(() => root.render(<Harness />));
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:local/1");
  act(() => root.unmount());
  expect(URL.revokeObjectURL).toHaveBeenLastCalledWith("blob:local/2");
});

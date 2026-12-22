// @vitest-environment jsdom

// The composer's send with files, as the brand rules ("attachments at once") change it: the message
// and its files show in the chat the moment it is sent, while the upload is still held open.

import type { Bot, ComputerStatus, ThreadSnapshot } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uploadArtifactFile } from "../../../lib/pages/artifact-open";
import { createPageSession } from "../../../lib/pages/pages";
import { spaceQueries } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { usePointAsk } from "../point-ask/use-point-ask";
import { useComposerActions } from "./use-composer-actions";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t, i18n: { locale: "en" } }) };
});
vi.mock("../../../lib/query/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/query/rpc")>()),
  rpcForSpace: () => rpc,
  createSpaceRpc: () => rpc,
}));
vi.mock("../../../lib/pages/artifact-open", () => ({ uploadArtifactFile: vi.fn() }));
vi.mock("../../../lib/composer/prepare-image", () => ({
  canPrepareImage: () => false,
  prepareImage: async (file: File) => file,
}));

const ref = <T,>(current: T) => ({ current });
const rpc = { threads: { send: vi.fn() } };
let latest: ReturnType<typeof useComposerActions>;
let root: ReturnType<typeof createQueryRoot>;
const props: Omit<Parameters<typeof useComposerActions>[0], "pointAsk"> = {
  rpc: rpc as unknown as ReturnType<typeof createSpaceRpc>,
  queries: spaceQueries(null, null),
  spaceId: null,
  pageSession: createPageSession(),
  activeId: "bot-1",
  inGroup: false,
  groupId: undefined,
  activeBotId: ref<string | undefined>("bot-1"),
  activeGroupId: ref<string | undefined>(undefined),
  botsRef: ref<Bot[]>([]),
  bootstrapMe: null,
  activeSnapshot: { threadId: "t-1", messages: [] } as unknown as ThreadSnapshot,
  navigate: vi.fn(),
  refreshBots: async () => undefined,
  refreshThreadRef: ref(async () => ({}) as ThreadSnapshot),
  refreshGroupThreadRef: ref(async () => ({}) as ThreadSnapshot),
  updateSnapshot: () => undefined,
  terminalRunReceipts: ref(new Set<string>()),
  computerRef: ref<ComputerStatus | null>(null),
  commitComputer: () => undefined,
  clearReadBoundary: () => undefined,
  flushPendingBrowserNotifications: () => undefined,
};

function Harness() {
  const pointAsk = usePointAsk({
    bots: [],
    activeBotId: "bot-1",
    navigate: props.navigate,
    me: null,
  });
  latest = useComposerActions({ ...props, pointAsk });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(uploadArtifactFile).mockReset();
  rpc.threads.send.mockReset();
  root = createQueryRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function sendWhileUploadHeld() {
  const upload = deferred<{ id: string }>();
  vi.mocked(uploadArtifactFile).mockReturnValue(upload.promise);
  const file = new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" });
  act(() => void latest.onAttachmentPick([file]));
  let sent!: Promise<boolean>;
  act(() => {
    sent = latest.sendMessage("the report", [], "nonce-1");
  });
  await act(flush);
  await vi.waitFor(() => expect(uploadArtifactFile).toHaveBeenCalled());
  return { upload, sent };
}

it("shows the message with its file at once and takes the file out of the composer", async () => {
  const { upload, sent } = await sendWhileUploadHeld();
  expect(rpc.threads.send).not.toHaveBeenCalled();
  const [message] = latest.transcriptProps.transcript?.messages ?? [];
  expect(message?.blocks).toEqual([
    { kind: "text", text: "the report" },
    expect.objectContaining({ kind: "file", name: "report.pdf" }),
  ]);
  expect(latest.activePendingAttachments).toEqual([]);

  rpc.threads.send.mockResolvedValue({ runId: "run-1", taskId: "task-1", seq: 0 });
  upload.resolve({ id: "artifact-1" });
  await act(async () => void (await sent));
  expect(rpc.threads.send).toHaveBeenCalledWith(
    expect.objectContaining({ artifactIds: ["artifact-1"] }),
  );
  expect(latest.activePendingAttachments).toEqual([]);
});

it("gives the file back to the composer when its upload fails", async () => {
  const { upload, sent } = await sendWhileUploadHeld();
  upload.reject(new Error("offline"));
  await act(async () => void (await sent));
  expect(latest.transcriptProps.transcript).toBeUndefined();
  expect(latest.activePendingAttachments.map((pending) => pending.file.name)).toEqual([
    "report.pdf",
  ]);
});

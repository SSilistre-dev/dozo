// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  status: vi.fn(),
  files: vi.fn(),
  readFile: vi.fn(),
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
  takeover: vi.fn(),
  release: vi.fn(),
  toastError: vi.fn(),
  saveBytes: vi.fn(),
}));

vi.mock("../lib/query/rpc", () => {
  const rpc = {
    computer: {
      status: api.status,
      files: api.files,
      readFile: api.readFile,
      downloadFile: api.downloadFile,
      uploadFile: api.uploadFile,
      takeover: api.takeover,
      release: api.release,
    },
  };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => "space-1",
  };
});
vi.mock("../lib/dozo-error-text", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
  toastError: api.toastError,
}));
vi.mock("../lib/pages/artifact-open", () => ({
  decodeArtifactBase64: (value: string) => value,
  downloadArtifactBytes: api.saveBytes,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@rakazo/ui-web", async (load) => ({
  ...(await load<typeof import("@rakazo/ui-web")>()),
  ContextMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));
vi.mock("../components/ConfirmDialog", () => ({
  ConfirmDialog: (props: {
    open: boolean;
    title: string;
    confirmLabel: string;
    onConfirm: () => void;
    onCancel: () => void;
  }) =>
    props.open ? (
      <div>
        <p>{props.title}</p>
        <button type="button" onClick={props.onConfirm}>
          {props.confirmLabel}
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    ) : null,
}));

import { QueryUserProvider } from "../lib/query/query";
import { DozoSurfaceHost, openDozoSurface } from "./dozo-surfaces";
import { DozoComputerFilesMenuItem } from "./shell/dozo-computer-files-menu-item";

const running = { computerId: "c1", state: "running", busyBotName: null };
const listing = [
  { path: "b.txt", kind: "file", size: 2048 },
  { path: "shot.png", kind: "file", size: 10 },
  { path: "src", kind: "dir", size: 0 },
];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

/** Lets the reads a step started answer and render (each is a resolved promise, then a render). */
async function settle() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}

async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <QueryUserProvider value="user-1">{node}</QueryUserProvider>
      </QueryClientProvider>,
    );
  });
  await settle();
}

async function open() {
  await render(<DozoSurfaceHost />);
  await act(async () => openDozoSurface("computer-files", { botId: "bot-1" }));
  await loaded();
}

/** The surface loads lazily: wait until its folder read has answered and shown. */
async function loaded() {
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=dozo-computer-files]")).not.toBeNull(),
  );
  await settle();
}

const text = () => document.body.textContent ?? "";
function button(name: string) {
  const found = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === name || item.getAttribute("aria-label") === name,
  );
  if (!found) throw new Error(`no button ${name} in: ${text()}`);
  return found;
}
async function click(name: string) {
  await act(async () => button(name).click());
  await settle();
}
async function upload(name: string, content: string) {
  const input = document.querySelector<HTMLInputElement>("input[type=file]");
  if (!input) throw new Error(`no upload in: ${text()}`);
  const bytes = new TextEncoder().encode(content);
  const file = { name, arrayBuffer: async () => bytes.buffer };
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(api)) mock.mockReset();
  api.status.mockResolvedValue(running);
  api.files.mockResolvedValue(listing);
  api.uploadFile.mockResolvedValue({ ok: true });
  api.takeover.mockResolvedValue({ leaseId: "lease-1", expiresAt: "" });
  api.release.mockResolvedValue({ ok: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the bot menu's Computer files", () => {
  const item = (
    <DozoComputerFilesMenuItem rpc={{} as never} botId="bot-1" name="Ada" onClose={vi.fn()} />
  );

  it("stays hidden for a bot without a computer", async () => {
    api.status.mockResolvedValue({ state: "stopped" });
    await render(item);
    expect(text()).not.toContain("Computer files");
  });

  it("opens the files of a bot that has one", async () => {
    await render(
      <>
        <DozoSurfaceHost />
        {item}
      </>,
    );
    await click("Computer files");
    await loaded();
    expect(api.files).toHaveBeenCalledWith({ botId: "bot-1", path: "." }, expect.anything());
    expect(text()).toContain("shot.png");
  });
});

describe("browsing", () => {
  it("lists folders first, opens one and goes back", async () => {
    await open();
    const rows = [...document.querySelectorAll("li")].map((row) => row.textContent);
    expect(rows).toEqual(["src", "b.txt2 KB", "shot.png10 B"]);
    api.files.mockResolvedValue([]);
    await click("src");
    expect(api.files).toHaveBeenLastCalledWith({ botId: "bot-1", path: "src" }, expect.anything());
    expect(text()).toContain("No files");
    api.files.mockResolvedValue(listing);
    await click("Back");
    expect(text()).toContain("Computer files");
    expect(() => button("Back")).toThrow();
  });

  it("says a folder could not be read", async () => {
    api.files.mockRejectedValue(new Error("down"));
    await open();
    expect(text()).toContain("Could not load");
  });

  it("reads the folder and the computer again on Refresh", async () => {
    await open();
    await click("Refresh");
    expect(api.files).toHaveBeenCalledTimes(2);
    expect(api.status).toHaveBeenCalledTimes(2);
  });

  it("closes on Escape", async () => {
    await open();
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    await settle();
    expect(text()).not.toContain("shot.png");
  });
});

describe("previews", () => {
  it("shows a text file and returns to the folder", async () => {
    api.readFile.mockResolvedValue({ path: "b.txt", content: "hello there" });
    await open();
    await click("b.txt2 KB");
    expect(text()).toContain("hello there");
    await click("Back");
    expect(text()).toContain("shot.png");
  });

  it("says a file the server cannot show as text has no preview", async () => {
    api.readFile.mockRejectedValue(Object.assign(new Error("binary"), { code: "BAD_REQUEST" }));
    await open();
    await click("b.txt2 KB");
    expect(text()).toContain("No preview for this file type.");
  });

  it("says a text read that failed otherwise could not load", async () => {
    api.readFile.mockRejectedValue(new Error("down"));
    await open();
    await click("b.txt2 KB");
    expect(text()).toContain("Could not load");
  });

  it("shows a picture from the running computer and downloads it", async () => {
    api.downloadFile.mockResolvedValue({ path: "shot.png", contentBase64: "QUJD" });
    await open();
    await click("shot.png10 B");
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,QUJD");
    await click("Download");
    expect(api.saveBytes).toHaveBeenCalledWith("shot.png", "image/png", "QUJD");
  });

  it("downloads any other file as bytes", async () => {
    api.readFile.mockResolvedValue({ path: "b.txt", content: "x" });
    api.downloadFile.mockResolvedValue({ path: "b.txt", contentBase64: "eA==" });
    await open();
    await click("b.txt2 KB");
    await click("Download");
    expect(api.saveBytes).toHaveBeenCalledWith("b.txt", "application/octet-stream", "eA==");
  });

  it("names the file a download failed for", async () => {
    api.readFile.mockResolvedValue({ path: "b.txt", content: "x" });
    api.downloadFile.mockRejectedValue(new Error("gone"));
    await open();
    await click("b.txt2 KB");
    await click("Download");
    expect(api.toastError).toHaveBeenCalledWith(
      "Could not download b.txt. Try again.",
      expect.any(Error),
    );
  });

  it("says a picture could not load", async () => {
    api.downloadFile.mockRejectedValue(new Error("down"));
    await open();
    await click("shot.png10 B");
    expect(text()).toContain("Could not load");
  });

  it("shows a stopped or sleeping computer instead of a picture, with no download", async () => {
    api.status.mockResolvedValue({ ...running, state: "stopped" });
    await open();
    await click("shot.png10 B");
    expect(text()).toContain("Computer is stopped");
    expect(() => button("Download")).toThrow();
    expect(api.downloadFile).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(container);
    api.status.mockResolvedValue({ ...running, state: "suspended" });
    await open();
    await click("shot.png10 B");
    expect(text()).toContain("Computer is asleep");
  });

  it("waits for the computer's state before reading a picture", async () => {
    api.status.mockReturnValue(new Promise(() => {}));
    await open();
    await click("shot.png10 B");
    expect(document.querySelector("img")).toBeNull();
    expect(text()).not.toContain("Computer is");
  });
});

describe("uploads", () => {
  it("sends under the control the person already holds", async () => {
    api.status.mockResolvedValue({ ...running, controlLeaseId: "held" });
    await open();
    await upload("note.txt", "hi");
    expect(api.uploadFile).toHaveBeenCalledWith({
      botId: "bot-1",
      path: "note.txt",
      contentBase64: btoa("hi"),
    });
    expect(api.takeover).not.toHaveBeenCalled();
    expect(api.files).toHaveBeenCalledTimes(2);
  });

  it("takes control of an idle computer for the upload and hands it back", async () => {
    await open();
    api.files.mockResolvedValue([]);
    await click("src");
    await upload("note.txt", "hi");
    expect(api.takeover).toHaveBeenCalledWith({ botId: "bot-1" });
    expect(api.uploadFile).toHaveBeenCalledWith({
      botId: "bot-1",
      path: "src/note.txt",
      contentBase64: btoa("hi"),
    });
    expect(api.release).toHaveBeenCalledWith({ botId: "bot-1", leaseId: "lease-1" });
  });

  it("asks before taking a working bot's computer", async () => {
    api.status.mockResolvedValue({ ...running, busyBotName: "Ada" });
    await open();
    await click("Upload");
    await upload("note.txt", "hi");
    expect(text()).toContain("Ada is working");
    await click("Cancel");
    expect(api.takeover).not.toHaveBeenCalled();
    await upload("note.txt", "hi");
    await click("Take control");
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    expect(api.release).toHaveBeenCalled();
  });

  it("names the file an upload failed for and still hands control back", async () => {
    api.uploadFile.mockRejectedValue(new Error("too large"));
    await open();
    await upload("big.bin", "x");
    expect(api.toastError).toHaveBeenCalledWith(
      "Could not upload big.bin. Try again.",
      expect.any(Error),
    );
    expect(api.release).toHaveBeenCalled();
  });

  it("offers no upload while someone else controls the computer", async () => {
    api.status.mockResolvedValue({ ...running, controlledByOther: true });
    await open();
    expect(() => button("Upload")).toThrow();
  });
});

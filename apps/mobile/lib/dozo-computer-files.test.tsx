// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Read = { data?: unknown; isError?: boolean; error?: unknown; isRefetching?: boolean };
type Save = {
  save: (input: never, send: unknown) => Promise<unknown>;
  onSaved?: (result: never, input: never) => unknown;
  onFailed?: (error: Error, input: never) => unknown;
};
type Header = {
  title: string;
  action: { label: string; onPress: () => void } | null;
};

const api = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  reads: {} as Record<string, Read>,
  inputs: {} as Record<string, unknown>,
  enabled: {} as Record<string, boolean>,
  refetch: vi.fn(),
  send: vi.fn(),
  alert: vi.fn(),
  pick: vi.fn(),
  share: vi.fn(),
  written: [] as string[],
  deleted: [] as string[],
  header: undefined as unknown,
  saves: [] as Promise<unknown>[],
}));

vi.mock("expo-document-picker", () => ({ getDocumentAsync: api.pick }));
vi.mock("expo-file-system", () => {
  class Directory {
    create() {}
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = typeof parts[0] === "string" ? parts[0] : "cache/download";
    }
    create() {}
    writeSync(content: string) {
      api.written.push(content);
    }
    async base64() {
      return `b64:${this.uri}`;
    }
    delete() {
      api.deleted.push(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: "cache" } };
});
vi.mock("expo-image", () => ({
  Image: ({
    source,
    accessibilityLabel,
  }: {
    source: { uri: string };
    accessibilityLabel: string;
  }) => <img src={source.uri} alt={accessibilityLabel} />,
}));
vi.mock("react-native", () => ({
  Alert: { alert: api.alert },
  Platform: { select: (options: { default: string }) => options.default },
  StyleSheet: { create: <T,>(styles: T) => styles },
  ScrollView: ({
    children,
    refreshControl,
  }: {
    children?: ReactNode;
    refreshControl?: ReactNode;
  }) => (
    <div>
      {refreshControl}
      {children}
    </div>
  ),
  RefreshControl: ({ onRefresh }: { onRefresh: () => void }) => (
    <button type="button" onClick={onRefresh}>
      refresh
    </button>
  ),
  Text: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  SettingsFooter: ({ children }: { children: string }) => <small>{children}</small>,
  SettingsRow: ({
    title,
    value,
    onPress,
  }: {
    title: string;
    value?: string;
    onPress: () => void;
  }) => (
    <button type="button" onClick={onPress}>
      {title}
      {value ? ` ${value}` : ""}
    </button>
  ),
}));
vi.mock("./api/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));
vi.mock("./artifacts/artifact-open", () => ({ shareLocalFile: api.share }));
vi.mock("./layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("./native/native", () => ({
  native: { label: "label", secondaryLabel: "gray", groupedPage: "page" },
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("./navigation/screen-header", () => ({
  useScreenHeader: (options: unknown) => {
    api.header = options;
  },
}));
vi.mock("./query/query", () => ({
  rpcQuery: (proc: string, input?: unknown) => ({ queryKey: [proc, input] }),
  useSave: (options: Save) => ({
    pending: false,
    run: (input: never) => {
      api.saves.push(
        options
          .save(input, api.send)
          .then((result) => options.onSaved?.(result as never, input))
          .catch((error: Error) => options.onFailed?.(error, input)),
      );
    },
  }),
}));
vi.mock("./query/screen-query", () => ({
  useScreenQuery: (read: { queryKey: [string, unknown] }, options?: { enabled?: boolean }) => {
    const [proc, input] = read.queryKey;
    api.inputs[proc] = input;
    api.enabled[proc] = options?.enabled ?? true;
    return { ...api.reads[proc], refetch: api.refetch };
  },
}));

import { router, useLocalSearchParams } from "expo-router";
import DozoComputerFiles from "../app/dozo-computer-files";
import { useDozoComputerFilesActions } from "../components/dozo-computer-files-action";

const running = { state: "running", busyBotName: null };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const header = () => api.header as Header;
const text = () => container.textContent ?? "";
async function show() {
  await act(async () => root.render(<DozoComputerFiles />));
}
async function press(name: string) {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`no button ${name} in: ${text()}`);
  await act(async () => found.click());
}
async function headerAction() {
  await act(async () => header().action?.onPress());
  await act(async () => {
    await Promise.all(api.saves);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of [api.refetch, api.send, api.alert, api.pick, api.share]) mock.mockReset();
  api.params = { botId: "bot-1" };
  vi.mocked(useLocalSearchParams).mockImplementation(() => api.params);
  api.reads = {
    "computer/status": { data: running },
    "computer/files": {
      data: [
        { path: "b.txt", kind: "file", size: 10 },
        { path: "src", kind: "dir", size: 0 },
      ],
    },
  };
  api.inputs = {};
  api.enabled = {};
  api.written = [];
  api.deleted = [];
  api.saves = [];
  api.header = undefined;
  api.send.mockImplementation(async (proc: string) =>
    proc === "computer/takeover" ? { leaseId: "lease-1" } : { ok: true },
  );
  api.pick.mockResolvedValue({ canceled: false, assets: [{ uri: "picked/a.txt", name: "a.txt" }] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("a folder", () => {
  it("lists folders first and opens a folder or a file on its own screen", async () => {
    await show();
    expect(header().title).toBe("Computer files");
    expect(api.inputs["computer/files"]).toEqual({ botId: "bot-1", path: "." });
    expect([...container.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "refresh",
      "src",
      "b.txt 10 B",
    ]);
    await press("src");
    expect(vi.mocked(router.push)).toHaveBeenLastCalledWith({
      pathname: "/dozo-computer-files",
      params: { botId: "bot-1", path: "src" },
    });
    await press("b.txt 10 B");
    expect(vi.mocked(router.push)).toHaveBeenLastCalledWith({
      pathname: "/dozo-computer-files",
      params: { botId: "bot-1", file: "b.txt" },
    });
  });

  it("names an inner folder and reads it and the computer again on pull to refresh", async () => {
    api.params = { botId: "bot-1", path: "src/lib" };
    await show();
    expect(header().title).toBe("lib");
    await press("refresh");
    expect(api.refetch).toHaveBeenCalledTimes(2);
  });

  it("says when a folder is empty, still loading or could not be read", async () => {
    api.reads["computer/files"] = { data: [] };
    await show();
    expect(text()).toContain("No files");
    api.reads["computer/files"] = {};
    await show();
    expect(text()).toBe("refresh");
    api.reads["computer/files"] = { isError: true, error: new Error("down") };
    await show();
    expect(text()).toContain("Could not load");
  });

  it("offers upload only while the computer runs and nobody else controls it", async () => {
    api.reads["computer/status"] = { data: { ...running, controlledByOther: true } };
    await show();
    expect(header().action).toBeNull();
    api.reads["computer/status"] = { data: { ...running, state: "stopped" } };
    await show();
    expect(header().action).toBeNull();
  });
});

describe("an upload", () => {
  it("goes up under the control the person holds, and the picked copy is removed", async () => {
    api.reads["computer/status"] = { data: { ...running, controlLeaseId: "held" } };
    api.params = { botId: "bot-1", path: "src" };
    await show();
    expect(header().action?.label).toBe("Upload");
    await headerAction();
    expect(api.send.mock.calls).toEqual([
      [
        "computer/uploadFile",
        { botId: "bot-1", path: "src/a.txt", contentBase64: "b64:picked/a.txt" },
      ],
    ]);
    expect(api.deleted).toEqual(["picked/a.txt"]);
  });

  it("takes control of an idle computer for the upload and hands it back", async () => {
    await show();
    await headerAction();
    expect(api.send.mock.calls.map(([proc]) => proc)).toEqual([
      "computer/takeover",
      "computer/uploadFile",
      "computer/release",
    ]);
    expect(api.send).toHaveBeenLastCalledWith("computer/release", {
      botId: "bot-1",
      leaseId: "lease-1",
    });
  });

  it("does nothing when the picker is cancelled", async () => {
    api.pick.mockResolvedValue({ canceled: true, assets: null });
    await show();
    await headerAction();
    expect(api.send).not.toHaveBeenCalled();
  });

  it("asks before taking a working bot's computer", async () => {
    api.reads["computer/status"] = { data: { ...running, busyBotName: "Ada" } };
    await show();
    await headerAction();
    expect(api.send).not.toHaveBeenCalled();
    const [title, , choices] = api.alert.mock.calls[0] as [
      string,
      unknown,
      { text: string; onPress?: () => void }[],
    ];
    expect(title).toBe("Ada is working");
    expect(choices.map((choice) => choice.text)).toEqual(["Cancel", "Take control"]);
    await act(async () => choices[1]?.onPress?.());
    await act(async () => {
      await Promise.all(api.saves);
    });
    expect(api.send).toHaveBeenCalledWith("computer/uploadFile", expect.anything());
  });

  it("names the file a failed upload was for", async () => {
    api.send.mockImplementation(async (proc: string) => {
      if (proc === "computer/takeover") return { leaseId: "lease-1" };
      if (proc === "computer/uploadFile") throw new Error("too large");
      return { ok: true };
    });
    await show();
    await headerAction();
    expect(api.alert).toHaveBeenCalledWith("Could not upload a.txt. Try again.", "");
    expect(api.send).toHaveBeenLastCalledWith("computer/release", expect.anything());
  });
});

describe("a file", () => {
  it("shows text and downloads it through the share sheet", async () => {
    api.params = { botId: "bot-1", file: "notes/b.txt" };
    api.reads["computer/readFile"] = { data: { content: "hello there" } };
    api.send.mockResolvedValue({ contentBase64: "eA==" });
    await show();
    expect(header().title).toBe("b.txt");
    expect(text()).toBe("hello there");
    expect(header().action?.label).toBe("Download");
    await headerAction();
    expect(api.send).toHaveBeenCalledWith("computer/downloadFile", {
      botId: "bot-1",
      path: "notes/b.txt",
    });
    expect(api.written).toEqual(["eA=="]);
    expect(api.share).toHaveBeenCalledWith("cache/download", "application/octet-stream", "b.txt");
  });

  it("names the file a failed download was for", async () => {
    api.params = { botId: "bot-1", file: "b.txt" };
    api.reads["computer/readFile"] = { data: { content: "x" } };
    api.send.mockRejectedValue(new Error("gone"));
    await show();
    await headerAction();
    expect(api.alert).toHaveBeenCalledWith("Could not download b.txt. Try again.", "");
  });

  it("says when text has no preview, is loading or could not be read", async () => {
    api.params = { botId: "bot-1", file: "b.bin" };
    api.reads["computer/readFile"] = {
      isError: true,
      error: Object.assign(new Error("binary"), { code: "BAD_REQUEST" }),
    };
    await show();
    expect(text()).toBe("No preview for this file type.");
    api.reads["computer/readFile"] = { isError: true, error: new Error("down") };
    await show();
    expect(text()).toBe("Could not load");
    api.reads["computer/readFile"] = {};
    await show();
    expect(text()).toBe("");
  });

  it("shows a picture of a running computer, saved with its type", async () => {
    api.params = { botId: "bot-1", file: "shot.png" };
    api.reads["computer/downloadFile"] = { data: { contentBase64: "QUJD" } };
    api.send.mockResolvedValue({ contentBase64: "QUJD" });
    await show();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,QUJD");
    await headerAction();
    expect(api.share).toHaveBeenCalledWith("cache/download", "image/png", "shot.png");
  });

  it("says a picture is loading, failed, or waits for a stopped or sleeping computer", async () => {
    api.params = { botId: "bot-1", file: "shot.png" };
    api.reads["computer/downloadFile"] = {};
    await show();
    expect(text()).toBe("");
    api.reads["computer/downloadFile"] = { isError: true, error: new Error("down") };
    await show();
    expect(text()).toBe("Could not load");
    api.reads["computer/status"] = { data: { ...running, state: "stopped" } };
    await show();
    expect(text()).toBe("Computer is stopped");
    expect(header().action).toBeNull();
    api.reads["computer/status"] = { data: { ...running, state: "suspended" } };
    await show();
    expect(text()).toBe("Computer is asleep");
    api.reads["computer/status"] = {};
    await show();
    expect(text()).toBe("");
  });
});

describe("the profile menu's Computer files", () => {
  function Actions() {
    const actions = useDozoComputerFilesActions("bot-1");
    return (
      <>
        {actions.map((action) => (
          <button key={action.id} type="button" onClick={action.onPress}>
            {action.text}
          </button>
        ))}
      </>
    );
  }

  it("shows for a bot with a computer and opens its files", async () => {
    api.reads["computer/status"] = { data: { ...running, computerId: "c1" } };
    await act(async () => root.render(<Actions />));
    await press("Computer files");
    expect(vi.mocked(router.push)).toHaveBeenCalledWith({
      pathname: "/dozo-computer-files",
      params: { botId: "bot-1" },
    });
  });

  it("stays hidden for a bot without one", async () => {
    await act(async () => root.render(<Actions />));
    expect(text()).toBe("");
    expect(api.enabled["computer/status"]).toBe(true);
  });

  it("reads nothing in a group chat's header, which has no bot", async () => {
    function NoBot() {
      useDozoComputerFilesActions("");
      return null;
    }
    await act(async () => root.render(<NoBot />));
    expect(api.enabled["computer/status"]).toBe(false);
  });
});

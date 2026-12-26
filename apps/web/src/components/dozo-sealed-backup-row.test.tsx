// @vitest-environment jsdom
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { scrypt } from "node:crypto";
import type { SealedKdf } from "@rakazo/core/dozo-sealed-file";
import {
  SEALED_ACCOUNT_FILE_MAX_BYTES,
  SEALED_ACCOUNT_MAX_BYTES,
} from "@rakazo/core/dozo-sealed-file";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The smallest cost the reader accepts, to keep the tests fast.
const KDF: SealedKdf = { logN: 15, r: 8, p: 1 };
const PASSWORD = "correct horse battery";
const ZIP = new Uint8Array(70 * 1024).map((_, index) => (index * 7) % 251);

const toastSuccess = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  token: vi.fn(),
  confirmed: vi.fn(),
  recheck: vi.fn(),
  fetch: vi.fn(),
  onImported: vi.fn(),
}));

vi.mock("../lib/query/rpc", () => {
  const rpc = { export: { accountToken: api.token } };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
    recheckSessionOnUnauthorized: api.recheck,
  };
});
vi.mock("./account/ConfirmIdentityDialog", () => ({
  useIdentityConfirmation: () => ({
    withIdentityConfirmation: <T,>(action: () => Promise<T>) => {
      api.confirmed();
      return action();
    },
    identityDialog: null,
  }),
}));
// Node's scrypt in place of the page's script one: the same key (the codec's own test holds the two
// equal) in a fraction of the time, which under coverage ran each derivation to the test's limit.
vi.mock("@noble/hashes/scrypt.js", () => ({
  scryptAsync: (
    password: Uint8Array,
    salt: Uint8Array,
    { N, r, p, dkLen }: { N: number; r: number; p: number; dkLen: number },
  ) =>
    new Promise<Uint8Array>((resolve, reject) => {
      scrypt(password, salt, dkLen, { N, r, p, maxmem: 256 * N * r }, (error, key) =>
        error ? reject(error) : resolve(key),
      );
    }),
}));
vi.mock("./dozo-sealed-backup-codec", async (importOriginal) => {
  const codec = await importOriginal<typeof Codec>();
  return {
    ...codec,
    sealAccountExport: (zip: Blob, password: string) => codec.sealAccountExport(zip, password, KDF),
  };
});
vi.mock("../../../../packages/i18n/src/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./settings/SettingsRows", () => ({
  SettingsRow: ({
    label,
    control,
    children,
  }: {
    label: ReactNode;
    control: ReactNode;
    children: ReactNode;
  }) => (
    <div>
      <span>{label}</span>
      {control}
      {children}
    </div>
  ),
}));
vi.mock("@rakazo/ui-web", () => ({
  toast: { success: toastSuccess },
  Button: (props: ComponentProps<"button">) => <button type="button" {...props} />,
  Spinner: () => <span />,
  Dialog: ({
    open,
    onOpenChange,
    children,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    children: ReactNode;
  }) =>
    open ? (
      <div role="dialog">
        <button type="button" data-testid="dismiss" onClick={() => onOpenChange(false)} />
        {children}
      </div>
    ) : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ htmlFor, children }: ComponentProps<"label">) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  Input: (props: ComponentProps<"input">) => <input {...props} />,
}));

import type * as Codec from "./dozo-sealed-backup-codec";
import { openAccountBackup, sealAccountExport } from "./dozo-sealed-backup-codec";
import { DozoSealedBackupRow } from "./dozo-sealed-backup-row";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let downloads: { name: string; blob: Blob; revoked: boolean }[];
let consoleCalls: unknown[][];

beforeEach(() => {
  toastSuccess.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom's Blob cannot stream; the page's can.
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal("fetch", api.fetch);
  for (const fn of Object.values(api)) fn.mockReset();
  api.token.mockResolvedValue({ token: "tok/1" });
  api.onImported.mockResolvedValue(undefined);
  downloads = [];
  const urls = new Map<string, Blob>();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        const url = `blob:test/${urls.size}`;
        urls.set(url, blob);
        return url;
      },
      revokeObjectURL: (url: string) => {
        for (const download of downloads)
          if (urls.get(url) === download.blob) download.revoked = true;
      },
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ name: this.download, blob: urls.get(this.href) as Blob, revoked: false });
  });
  consoleCalls = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  // Nothing the page sent or logged carried the password.
  for (const [url, init] of api.fetch.mock.calls as [string, RequestInit | undefined][]) {
    expect(url).not.toContain(PASSWORD);
    expect(JSON.stringify(init?.headers ?? {})).not.toContain(PASSWORD);
  }
  expect(JSON.stringify(consoleCalls.map((args) => args.map(String)))).not.toContain(PASSWORD);
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function render() {
  await act(async () => root.render(<DozoSealedBackupRow onImported={api.onImported} />));
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const dialog = () => container.querySelector('[role="dialog"]');
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;
const field = (label: string) => {
  const found = [...container.querySelectorAll("label")].find((node) => node.textContent === label);
  return container.querySelector(`#${CSS.escape(found?.htmlFor ?? "")}`) as HTMLInputElement;
};

async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: Element | null) {
  await act(async () => (element as HTMLElement).click());
}

const submit = () => byTestId("dozo-backup-submit") as HTMLButtonElement;

async function pick(file: { name: string; size: number }) {
  const input = byTestId("dozo-backup-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

async function bodyBytes(body: unknown): Promise<Uint8Array> {
  return new Uint8Array(await (body as Blob).arrayBuffer());
}

describe("backing up the account into one sealed file", () => {
  it("seals the export in the page and downloads it as a .dozobackup", async () => {
    api.fetch.mockResolvedValue(new Response(ZIP, { status: 200 }));
    await render();
    await click(byTestId("dozo-backup-create"));
    expect(dialog()).not.toBeNull();
    await type("Backup password", PASSWORD);
    await type("Confirm password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect([downloads.length, alertText()]).toEqual([1, null]), {
      timeout: 20_000,
    });
    expect(api.confirmed).toHaveBeenCalled();
    expect(api.fetch).toHaveBeenCalledWith(
      "/api/account/export?token=tok%2F1",
      expect.objectContaining({ credentials: "include" }),
    );
    const [download] = downloads;
    expect(download?.name).toMatch(/^Dozo \d{4}-\d{2}-\d{2}\.dozobackup$/);
    // Still readable while the browser saves it: a WebKit download reads the URL after the click.
    expect(download?.revoked).toBe(false);
    const sealed = await bodyBytes(download?.blob);
    expect(new TextDecoder().decode(sealed.subarray(0, 8))).toBe("DOZOBAK\n");
    expect(Buffer.from(sealed).includes(Buffer.from(PASSWORD))).toBe(false);
    const zip = await openAccountBackup(new NodeBlob([sealed]) as Blob, PASSWORD);
    expect(await bodyBytes(zip)).toEqual(ZIP);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(toastSuccess).toHaveBeenCalledWith("Done");
    // The next backup lets the last one's URL go, and so does leaving the settings.
    api.fetch.mockResolvedValue(new Response(ZIP, { status: 200 }));
    await click(byTestId("dozo-backup-create"));
    await type("Backup password", PASSWORD);
    await type("Confirm password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(downloads).toHaveLength(2), { timeout: 20_000 });
    expect(downloads.map((each) => each.revoked)).toEqual([true, false]);
    await act(async () => root.render(<div />));
    expect(downloads.map((each) => each.revoked)).toEqual([true, true]);
  });

  // The export's answer as the page sees it; its body stands in for a stream too large to make.
  const exportAnswer = (
    body: ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
  ) => ({
    ok: true,
    status: 200,
    headers: new Headers(headers),
    body,
  });

  async function backUpExpectingTooLarge() {
    await render();
    await click(byTestId("dozo-backup-create"));
    await type("Backup password", PASSWORD);
    await type("Confirm password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(alertText()).toBe("The file is too large"));
    expect(downloads).toHaveLength(0);
  }

  it("refuses an export whose declared length is over the limit without reading it", async () => {
    const source = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          source.pulled++;
          controller.enqueue(new Uint8Array(10));
        },
        cancel() {
          source.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const length = String(SEALED_ACCOUNT_MAX_BYTES + 1);
    api.fetch.mockResolvedValue(exportAnswer(body, { "content-length": length }));
    await backUpExpectingTooLarge();
    expect(source).toEqual({ pulled: 0, cancelled: true });
  });

  it("stops reading an export without a length as soon as it passes the limit", async () => {
    const source = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          source.pulled++;
          // A part as large as the limit allows, twice: the second passes it.
          controller.enqueue({ length: SEALED_ACCOUNT_MAX_BYTES / 2 + 1 } as Uint8Array);
        },
        cancel() {
          source.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    api.fetch.mockResolvedValue(exportAnswer(body));
    await backUpExpectingTooLarge();
    expect(source.cancelled).toBe(true);
    expect(source.pulled).toBeLessThanOrEqual(3);
  });

  it("asks for matching passwords of at least 12 characters before anything is fetched", async () => {
    await render();
    await click(byTestId("dozo-backup-create"));
    await type("Backup password", "short");
    await type("Confirm password", "short");
    expect(submit().disabled).toBe(true);
    await type("Backup password", "x".repeat(11));
    await type("Confirm password", "x".repeat(11));
    expect(submit().disabled).toBe(true);
    await type("Backup password", "x".repeat(12));
    await type("Confirm password", "x".repeat(12));
    expect(submit().disabled).toBe(false);
    await type("Backup password", PASSWORD);
    await type("Confirm password", `${PASSWORD}!`);
    await click(submit());
    expect(alertText()).toBe("Passwords do not match");
    expect(api.token).not.toHaveBeenCalled();
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("says when the export cannot be fetched, and clears the password", async () => {
    api.fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    api.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await render();
    await click(byTestId("dozo-backup-create"));
    for (const message of ["Could not continue", "Could not reach the server"]) {
      await type("Backup password", PASSWORD);
      await type("Confirm password", PASSWORD);
      await click(submit());
      await vi.waitFor(() => expect(alertText()).toBe(message));
      expect(field("Backup password").value).toBe("");
      expect(field("Confirm password").value).toBe("");
    }
    expect(downloads).toHaveLength(0);
  });

  it("shows nothing when the identity check is dismissed", async () => {
    api.token.mockRejectedValue({ code: "IDENTITY_CONFIRMATION_REQUIRED" });
    await render();
    await click(byTestId("dozo-backup-create"));
    await type("Backup password", PASSWORD);
    await type("Confirm password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(field("Backup password").value).toBe(""));
    expect(alertText()).toBeNull();
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("falls back to a general message for any other failure", async () => {
    api.token.mockRejectedValue(new Error("rpc failed"));
    await render();
    await click(byTestId("dozo-backup-create"));
    await type("Backup password", PASSWORD);
    await type("Confirm password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(alertText()).toBe("Could not continue"));
  });
});

describe("restoring the account from a sealed file", () => {
  it("opens the file picker for .dozobackup files", async () => {
    await render();
    const picker = vi.spyOn(byTestId("dozo-backup-file"), "click").mockImplementation(() => {});
    await click(byTestId("dozo-backup-restore"));
    expect(picker).toHaveBeenCalled();
    await pick(undefined as never);
    expect(dialog()).toBeNull();
  });

  async function sealedFile(password = PASSWORD) {
    const sealed = await sealAccountExport(new NodeBlob([ZIP]) as Blob, password);
    return new NodeFile([new Uint8Array(await sealed.arrayBuffer())], "Dozo 2026-11-22.dozobackup");
  }

  it("opens the file in the page and imports the zip inside it", async () => {
    api.fetch.mockResolvedValue(new Response(null, { status: 200 }));
    await render();
    expect(byTestId("dozo-backup-file").getAttribute("accept")).toBe(".dozobackup");
    await pick(await sealedFile());
    await type("Backup password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(api.onImported).toHaveBeenCalled(), { timeout: 20_000 });
    const [url, init] = api.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/account/import");
    expect(init).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/zip" },
      credentials: "include",
    });
    const body = await bodyBytes(init.body);
    expect(body).toEqual(ZIP);
    expect(Buffer.from(body).includes(Buffer.from(PASSWORD))).toBe(false);
    expect(api.recheck).toHaveBeenCalledWith(200);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(toastSuccess).toHaveBeenCalledWith("Done");
  });

  it("says before a restore that the backup comes in beside what is there, and waits for Restore", async () => {
    await render();
    await pick(await sealedFile());
    expect(dialog()?.textContent).toContain(
      "Adds each Space in this backup as a new Space. Nothing you have now is changed or replaced.",
    );
    expect(field("Backup password")).toBeTruthy();
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("does not say a backup adds Spaces when one is being made", async () => {
    await render();
    await click(byTestId("dozo-backup-create"));
    expect(dialog()?.textContent).not.toContain("as a new Space");
    expect(field("Backup password")).toBeTruthy();
  });

  it("still opens an older backup sealed with an 8-character password", async () => {
    api.fetch.mockResolvedValue(new Response(null, { status: 200 }));
    await render();
    await pick(await sealedFile("eight8ch"));
    await type("Backup password", "eight8c");
    expect(submit().disabled).toBe(true);
    await type("Backup password", "eight8ch");
    expect(submit().disabled).toBe(false);
    await click(submit());
    await vi.waitFor(() => expect(api.onImported).toHaveBeenCalled(), { timeout: 20_000 });
    expect(await bodyBytes((api.fetch.mock.calls[0] as [string, RequestInit])[1].body)).toEqual(
      ZIP,
    );
  });

  it("keeps a done restore done when the refresh after it fails, and says so in the console", async () => {
    api.fetch.mockResolvedValue(new Response(null, { status: 200 }));
    api.onImported.mockRejectedValue(new Error("refresh failed"));
    await render();
    await pick(await sealedFile());
    await type("Backup password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Done"), { timeout: 20_000 });
    expect(dialog()).toBeNull();
    expect(consoleCalls.flat().map(String).join(" ")).toContain("refresh failed");
  });

  it("says a wrong password or a damaged file in one message and imports nothing", async () => {
    await render();
    await pick(await sealedFile());
    await type("Backup password", "another password");
    await click(submit());
    await vi.waitFor(() => expect(alertText()).toBe("Wrong password, or the file is damaged"), {
      timeout: 20_000,
    });
    expect(field("Backup password").value).toBe("");
    await pick(new NodeFile(["not a backup at all"], "x.dozobackup"));
    await type("Backup password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(alertText()).toBe("Wrong password, or the file is damaged"));
    expect(api.fetch).not.toHaveBeenCalled();
    expect(api.onImported).not.toHaveBeenCalled();
  });

  it("refuses a file over the import's limit before reading it", async () => {
    await render();
    const read = vi.fn();
    const big = { name: "big.dozobackup", size: SEALED_ACCOUNT_FILE_MAX_BYTES + 1, stream: read };
    await pick(big);
    await type("Backup password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(alertText()).toBe("The file is too large"));
    expect(read).not.toHaveBeenCalled();
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("shows the import's own refusal, and a server it cannot reach", async () => {
    api.fetch.mockResolvedValueOnce(
      Response.json({ error: "This export is too large to import." }, { status: 413 }),
    );
    api.fetch.mockResolvedValueOnce(new Response("oops", { status: 500 }));
    api.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await render();
    await pick(await sealedFile());
    const messages = [
      "This export is too large to import.",
      "Could not continue",
      "Could not reach the server",
    ];
    for (const message of messages) {
      await type("Backup password", PASSWORD);
      await click(submit());
      await vi.waitFor(() => expect(alertText()).toBe(message), { timeout: 20_000 });
    }
    expect(api.onImported).not.toHaveBeenCalled();
    // Three restores, each deriving the key again: more than the default limit on a busy runner.
  }, 60_000);

  it("forgets the password when the dialog closes, and stays open while it works", async () => {
    await render();
    await pick(await sealedFile());
    await type("Backup password", PASSWORD);
    await click(byTestId("dozo-backup-cancel"));
    expect(dialog()).toBeNull();
    await click(byTestId("dozo-backup-create"));
    expect(field("Backup password").value).toBe("");
    await click(byTestId("dismiss"));
    expect(dialog()).toBeNull();
    api.fetch.mockReturnValue(new Promise(() => {}));
    await pick(await sealedFile());
    await type("Backup password", PASSWORD);
    await click(submit());
    await vi.waitFor(() => expect(api.fetch).toHaveBeenCalled(), { timeout: 20_000 });
    await click(byTestId("dismiss"));
    expect(dialog()).not.toBeNull();
  });
});

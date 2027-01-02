// @vitest-environment jsdom
import type { ComputerStatus } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import type * as UiWeb from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
  signInOnDevice: vi.fn(),
  restoreDefault: vi.fn(),
}));

vi.mock("../../lib/query/rpc", () => {
  const rpc = { dozoSiteSessions: { ...api, list: (input: unknown) => api.list(input) } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/dozo-error-text", () => ({
  errorText: (error: unknown, fallback = "Something went wrong") =>
    error instanceof Error && error.message ? error.message : fallback,
}));
vi.mock("../../lib/locale/relative-time", () => ({ formatRelativeTime: () => "1h ago" }));
// The one timer the dialog arms, run by hand.
const timer = vi.hoisted(() => ({ fire: null as null | (() => void), ms: null as number | null }));
vi.mock("@rakazo/chat-ui/hooks", () => ({
  useTimeout: (callback: () => void, ms: number | null) => {
    timer.fire = callback;
    timer.ms = ms;
  },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ConfirmDialog", () => ({
  ConfirmDialog: (props: {
    title: ReactNode;
    description?: ReactNode;
    children?: ReactNode;
    confirmLabel: ReactNode;
    confirmDisabled?: boolean;
    busy?: boolean;
    error?: ReactNode;
    onCancel: () => void;
    onConfirm: () => void;
  }) => (
    <div role="alertdialog">
      <p>{props.title}</p>
      {props.description}
      {props.children}
      {props.error ? <p role="alert">{props.error}</p> : null}
      <button type="button" disabled={props.busy} onClick={props.onCancel}>
        Cancel
      </button>
      <button
        type="button"
        data-confirm
        disabled={props.busy || props.confirmDisabled}
        onClick={props.onConfirm}
      >
        {props.confirmLabel}
      </button>
    </div>
  ),
}));
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<typeof UiWeb>()),
  Button: ({
    variant: _variant,
    size: _size,
    type = "button",
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type={type as "button"} {...props} />
  ),
  Dialog: ({
    children,
    onOpenChange,
  }: {
    children: ReactNode;
    onOpenChange: (open: boolean) => void;
  }) => (
    <div role="dialog">
      <button type="button" data-close onClick={() => onOpenChange(false)}>
        Close
      </button>
      {children}
    </div>
  ),
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Spinner: () => <span role="status" />,
}));

import { QueryUserProvider } from "../../lib/query/query";
import { SiteSessionsControl } from "./dozo-site-sessions";

const status = (over: Partial<ComputerStatus> = {}) =>
  ({ botId: "bot-1", state: "running", siteSessions: true, ...over }) as ComputerStatus;

const SITES = {
  sites: [
    {
      site: "example.com",
      since: "2026-11-19T09:00:00.000Z",
      lastUsedAt: "2026-11-19T10:00:00.000Z",
    },
    {
      // Just signed in: the browser has not saved its times yet.
      site: "alice.github.io",
      since: null,
      lastUsedAt: null,
    },
  ],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

async function render(computer: ComputerStatus | null = status(), botId = "bot-1", user = "first") {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value={user}>
          <SiteSessionsControl botId={botId} computer={computer} />
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
}

const labelled = <T extends Element = HTMLButtonElement>(label: string) =>
  container.querySelector<T & Element>(`[aria-label="${label}"]`);
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);
async function click(node: Element | null | undefined) {
  if (!node) throw new Error("Missing control");
  await act(async () => (node as HTMLElement).click());
  await act(flush);
}

async function openDialog() {
  await render();
  await click(labelled("Sites with cookies"));
}

async function type(value: string) {
  const input = labelled<HTMLInputElement>("Site to sign in to");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(api)) mock.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.list.mockResolvedValue(SITES);
  api.restoreDefault.mockResolvedValue({ ok: true });
  api.signOut.mockResolvedValue({ ok: true });
  api.signIn.mockResolvedValue({ leaseId: "lease-1", expiresAt: "2026-11-19T12:00:00.000Z" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

it("shows only on a running computer of this bot whose provider can read its sessions", async () => {
  for (const computer of [
    null,
    status({ botId: "bot-2" }),
    status({ state: "stopped" }),
    status({ siteSessions: undefined }),
  ]) {
    await render(computer);
    expect(labelled("Sites with cookies")).toBeNull();
  }
  await render();
  expect(labelled("Sites with cookies")).toBeTruthy();
  expect(api.list).not.toHaveBeenCalled();
});

it("reads the sites when opened and lists them with their last use", async () => {
  await openDialog();
  await vi.waitFor(() => expect(container.textContent).toContain("example.com"));
  expect(api.list).toHaveBeenCalledWith({ botId: "bot-1" });
  expect(container.textContent).toContain("alice.github.io");
  expect(container.textContent).toContain("1h ago");
  expect(container.textContent).not.toContain("stay signed in for everyone");
  await click(labelled("Close"));
  expect(container.querySelector("[role=dialog]")).toBeNull();
});

it("says sign-ins are shared before a sign-in in a shared space", async () => {
  await render(status({ shared: true }));
  await click(labelled("Sites with cookies"));
  expect(container.textContent).toContain(
    "Sites you sign in to stay signed in for everyone in this space",
  );
});

it("shows an empty list and a failed read with a retry", async () => {
  api.list.mockResolvedValueOnce({ sites: [] });
  await openDialog();
  await vi.waitFor(() => expect(container.textContent).toContain("No sites yet"));
  expect(button("Sign out of all")).toBeUndefined();
  await act(async () => root.unmount());
  client.clear();
  root = createRoot(container);
  api.list.mockRejectedValueOnce(new Error("Start the computer first."));
  await openDialog();
  await vi.waitFor(() => expect(container.textContent).toContain("Start the computer first."));
  await click(button("Retry"));
  await vi.waitFor(() => expect(container.textContent).toContain("example.com"));
});

it("signs out of one site after a confirmation, and of all sites", async () => {
  await openDialog();
  await vi.waitFor(() => expect(labelled("Sign out of example.com")).toBeTruthy());
  await click(labelled("Sign out of example.com"));
  expect(container.textContent).toContain("Sign out of example.com?");
  await click(button("Cancel"));
  expect(container.querySelector("[role=alertdialog]")).toBeNull();
  await click(labelled("Sign out of example.com"));
  await click(container.querySelector("[data-confirm]"));
  await vi.waitFor(() => expect(container.querySelector("[role=alertdialog]")).toBeNull());
  expect(api.signOut).toHaveBeenCalledWith({ botId: "bot-1", site: "example.com" });
  expect(api.list).toHaveBeenCalledTimes(2);
  await click(button("Sign out of all"));
  expect(container.textContent).toContain("Sign out of all sites?");
  await click(container.querySelector("[data-confirm]"));
  await vi.waitFor(() => expect(api.signOut).toHaveBeenLastCalledWith({ botId: "bot-1" }));
});

it("keeps the confirmation open with the reason when signing out fails", async () => {
  api.signOut.mockRejectedValueOnce(new Error("Someone else is using this computer"));
  await openDialog();
  await vi.waitFor(() => expect(labelled("Sign out of example.com")).toBeTruthy());
  await click(labelled("Sign out of example.com"));
  await click(container.querySelector("[data-confirm]"));
  await vi.waitFor(() =>
    expect(container.querySelector("[role=alert]")?.textContent).toBe(
      "Someone else is using this computer",
    ),
  );
});

it("signs in with one click: the server takes control and the dialog closes", async () => {
  await openDialog();
  expect(button("Sign in")?.disabled).toBe(true);
  await type("  example.com/login ");
  await click(button("Sign in"));
  await vi.waitFor(() => expect(container.querySelector("[role=dialog]")).toBeNull());
  expect(api.signIn).toHaveBeenCalledWith({ botId: "bot-1", url: "example.com/login" });
});

it("says why a sign-in could not take control", async () => {
  api.signIn.mockRejectedValueOnce(new Error("Stop the bot first"));
  await openDialog();
  await type("example.com");
  await act(async () => {
    container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true }));
  });
  await vi.waitFor(() => expect(container.textContent).toContain("Stop the bot first"));
  expect(container.querySelector("[role=dialog]")).not.toBeNull();
});

it("says a site just signed in to was used just now, and reads the list once more for its time", async () => {
  await openDialog();
  await vi.waitFor(() => expect(container.textContent).toContain("alice.github.io"));
  expect(container.textContent).toContain("just now");
  expect(timer.ms).toBe(35_000);
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => timer.fire?.());
  await act(flush);
  await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  // Once only: never a poll, even if a time is still unknown.
  expect(timer.ms).toBeNull();
});

it("arms nothing when every time is known", async () => {
  api.list.mockResolvedValue({ sites: [SITES.sites[0]] });
  await openDialog();
  await vi.waitFor(() => expect(container.textContent).toContain("example.com"));
  expect(timer.ms).toBeNull();
});

it("closes on the dialog's own dismissal too, as Escape does", async () => {
  await openDialog();
  await click(container.querySelector("[data-close]"));
  expect(container.querySelector("[role=dialog]")).toBeNull();
});

const mac = { deviceId: "device-a", name: "Studio Mac" };
const laptop = { deviceId: "device-b", name: "Work laptop" };
const active = { name: "Paired Mac", connected: false };
const paired = (devices = [mac, laptop], selected: typeof active | null = null) => ({
  ...SITES,
  paired: { devices, selected },
});
const picker = () => container.querySelector<HTMLButtonElement>('[role="combobox"]');
const confirm = () => container.querySelector<HTMLButtonElement>("[data-confirm]");
const prompt = () => container.querySelector('[role="alertdialog"]');
const address = () => labelled<HTMLInputElement>("Site to sign in to")!;

async function choose(name: string) {
  await click(picker());
  await click(
    [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === name),
  );
}

async function showPaired(data = paired()) {
  api.list.mockResolvedValue(data);
  await render(status({ shared: true }));
  await click(labelled("Sites with cookies"));
}

it("reviews the exact paired computer and public site before waiting for desktop Done", async () => {
  const desktop = deferred<{ signedIn: boolean }>();
  api.signInOnDevice.mockReturnValue(desktop.promise);
  await showPaired();
  await type("https://account.example.com/login?x=1#section");
  expect(container.textContent).toContain("stay signed in for everyone");
  expect(picker()?.closest("form")).toBeNull();
  expect(picker()?.textContent).toContain("Cloud computer");
  await choose(laptop.name);
  expect(container.textContent).not.toContain("stay signed in for everyone");
  expect(container.textContent).not.toContain("The bot can act as you");
  expect(button("Sign out")).toBeUndefined();
  expect(button("Sign out of all")).toBeUndefined();
  expect(container.querySelector("ul")).toBeNull();
  expect(container.textContent).toContain("example.com");
  await click(button("Continue"));
  expect(prompt()?.textContent).toContain("example.com");
  expect(prompt()?.textContent).toContain(laptop.name);
  expect(prompt()?.textContent).not.toContain("account.");
  expect(prompt()?.textContent).not.toContain("section");
  expect(api.signInOnDevice).not.toHaveBeenCalled();
  await click(button("Cancel"));
  expect(api.signInOnDevice).not.toHaveBeenCalled();
  await click(button("Continue"));
  await click(confirm());
  expect(api.signInOnDevice.mock.calls).toEqual([
    [{ botId: "bot-1", deviceId: laptop.deviceId, site: "example.com" }],
  ]);
  expect(confirm()?.disabled).toBe(true);
  expect(prompt()?.querySelector('[role="status"]')).toBe(document.activeElement);
  expect(button("Cancel")?.disabled).toBe(true);
  expect(picker()?.disabled).toBe(true);
  expect(address().disabled).toBe(true);
  expect(api.list).toHaveBeenCalledTimes(1);
  await click(confirm());
  expect(api.signInOnDevice).toHaveBeenCalledTimes(1);
  api.list.mockResolvedValue(paired([mac, laptop], { name: laptop.name, connected: true }));
  await act(async () => {
    desktop.resolve({ signedIn: true });
    await flush();
  });
  await act(flush);
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(prompt()).toBeNull();
  expect(address().value).toBe("");
  expect(button("Use default browser")).toBeTruthy();
  expect(api.signIn).not.toHaveBeenCalled();
});

it("rejects unsafe device addresses before review, clears the device draft on switching back and retains cloud sign-in", async () => {
  await showPaired();
  await choose(mac.name);
  for (const value of [
    "http://example.com",
    "https://localhost",
    "https://fixture@example.com",
    "https://127.0.0.1",
  ]) {
    await type(value);
    expect(address().getAttribute("aria-invalid")).toBe("true");
    expect(button("Continue")?.disabled).toBe(true);
    await act(async () => {
      container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true }));
    });
    expect(prompt()).toBeNull();
  }
  await type("example.com/login");
  expect(button("Continue")?.disabled).toBe(false);
  await choose("Cloud computer");
  expect(address().value).toBe("");
  expect(button("Sign in")?.disabled).toBe(true);
  expect(button("Sign out of all")).toBeTruthy();
  expect(api.signIn).not.toHaveBeenCalled();
  await type(" example.com/cloud ");
  await click(button("Sign in"));
  expect(api.signIn.mock.calls).toEqual([[{ botId: "bot-1", url: "example.com/cloud" }]]);
  expect(api.signInOnDevice).not.toHaveBeenCalled();
});

it("keeps the previous browser after a failed attempt or desktop Cancel, and clears the error", async () => {
  api.signInOnDevice
    .mockRejectedValueOnce(new Error("Computer unavailable"))
    .mockResolvedValueOnce({ signedIn: false });
  await showPaired(paired([mac], active));
  await choose(mac.name);
  await type("example.com/login");
  await click(button("Continue"));
  await click(confirm());
  expect(prompt()?.textContent).toContain("Computer unavailable");
  await click(confirm());
  expect(prompt()).toBeNull();
  expect(address().value).toBe("example.com/login");
  expect(container.textContent).toContain(active.name);
  expect(api.restoreDefault).not.toHaveBeenCalled();
  await click(button("Continue"));
  expect(prompt()?.textContent).not.toContain("Computer unavailable");
  expect(api.signInOnDevice).toHaveBeenCalledTimes(2);
});

it("never retargets a pending review to a different device or cloud when the list changes", async () => {
  await showPaired();
  await choose(mac.name);
  await type("example.com/login");
  await click(button("Continue"));
  api.list.mockResolvedValue(paired([{ ...laptop, name: mac.name }]));
  await act(async () => {
    await client.refetchQueries();
    await flush();
  });
  expect(confirm()?.disabled).toBe(true);
  await click(confirm());
  await click(button("Cancel"));
  expect(button("Continue")?.disabled).toBe(true);
  expect(button("Sign in")).toBeUndefined();
  api.list.mockResolvedValue(SITES);
  await act(async () => {
    await client.refetchQueries();
    await flush();
  });
  expect(button("Sign in")).toBeUndefined();
  await choose("Cloud computer");
  expect(picker()).toBeNull();
  expect(container.contains(document.activeElement)).toBe(true);
  expect(address().value).toBe("");
  expect(api.signIn).not.toHaveBeenCalled();
  expect(api.signInOnDevice).not.toHaveBeenCalled();
});

it("names a removed computer in the choice and the confirmation", async () => {
  await showPaired(paired([], { name: "", connected: false }));
  expect(container.textContent).toContain("Paired computer");
  await click(button("Use default browser"));
  expect(prompt()?.textContent).toContain("Paired computer");
  await click(confirm());
  expect(api.restoreDefault).toHaveBeenCalledWith({ botId: "bot-1" });
});

it("restores the default browser even when the paired computer is offline, without signing out", async () => {
  api.restoreDefault.mockRejectedValueOnce(new Error("Retry the change"));
  await showPaired(paired([], active));
  expect(container.textContent).toContain("Offline");
  expect(picker()?.textContent).toContain("Cloud computer");
  await click(button("Use default browser"));
  expect(prompt()?.textContent).toContain(active.name);
  await click(button("Cancel"));
  expect(api.restoreDefault).not.toHaveBeenCalled();
  await click(button("Use default browser"));
  await click(confirm());
  expect(prompt()?.textContent).toContain("Retry the change");
  api.list.mockResolvedValue(paired([], null));
  await click(confirm());
  expect(api.restoreDefault).toHaveBeenLastCalledWith({ botId: "bot-1" });
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(button("Use default browser")).toBeUndefined();
  expect(container.contains(document.activeElement)).toBe(true);
  expect(api.signOut).not.toHaveBeenCalled();
  expect(api.signInOnDevice).not.toHaveBeenCalled();
});

it("drops the device, address and review on close, bot switch and account switch", async () => {
  await showPaired();
  for (const next of ["close", "bot", "account"]) {
    await choose(mac.name);
    await type("example.com/login");
    await click(button("Continue"));
    if (next === "close") {
      await click(button("Cancel"));
      await click(labelled("Close"));
    } else {
      await render(status({ botId: "bot-2" }), "bot-2", next === "account" ? "another" : "first");
    }
    expect(container.querySelector("[role=dialog]")).toBeNull();
    await click(labelled("Sites with cookies"));
    expect(address().value).toBe("");
    expect(picker()?.textContent).toContain("Cloud computer");
    expect(prompt()).toBeNull();
  }
  expect(api.signInOnDevice).not.toHaveBeenCalled();
});

it("requires a new review after a rename and keeps the device draft out of a failed list read", async () => {
  await showPaired();
  await choose(mac.name);
  await type("example.com");
  await click(button("Continue"));
  api.list.mockResolvedValue(paired([{ ...mac, name: "Renamed" }]));
  await act(async () => {
    await client.refetchQueries();
    await flush();
  });
  expect(prompt()?.textContent).toContain(mac.name);
  expect(confirm()?.disabled).toBe(true);
  await click(button("Cancel"));
  expect(picker()?.textContent).toContain("Renamed");
  api.list.mockRejectedValueOnce(new Error("Read failed"));
  await act(async () => {
    await client.refetchQueries();
    await flush();
  });
  expect(button("Continue")?.disabled).toBe(true);
  expect(button("Sign in")).toBeUndefined();
  await click(button("Retry"));
  await click(button("Continue"));
  expect(prompt()?.textContent).toContain("Renamed");
  expect(api.signIn).not.toHaveBeenCalled();
  expect(api.signInOnDevice).not.toHaveBeenCalled();
});

it("does not overwrite the new bot's draft when a previous desktop request finishes", async () => {
  const desktop = deferred<{ signedIn: boolean }>();
  api.signInOnDevice.mockReturnValue(desktop.promise);
  await showPaired();
  await choose(mac.name);
  await type("example.com");
  await click(button("Continue"));
  await click(confirm());
  await render(status({ botId: "bot-2" }), "bot-2");
  await click(labelled("Sites with cookies"));
  await type("example.org");
  await act(async () => {
    desktop.resolve({ signedIn: true });
    await flush();
  });
  expect(address().value).toBe("example.org");
  expect(api.signInOnDevice).toHaveBeenCalledWith({
    botId: "bot-1",
    deviceId: mac.deviceId,
    site: "example.com",
  });
  expect(api.list.mock.calls).toEqual([[{ botId: "bot-1" }], [{ botId: "bot-2" }]]);
});

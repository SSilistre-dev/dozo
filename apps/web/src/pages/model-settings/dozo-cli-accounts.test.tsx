// @vitest-environment jsdom
import type { DozoCliTool } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  connect: vi.fn(),
  addAccount: vi.fn(),
  sendCode: vi.fn(),
  cancelLogin: vi.fn(),
  saveAgent: vi.fn(),
  removeAgent: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("../../lib/query/rpc", () => {
  const read = async () => [];
  // The query helpers are built from this client, so the reads a save invalidates must exist.
  const rpc = Object.assign(read, {
    models: { list: read, credentials: read },
    dozoCliAccounts: {
      list: api.list,
      connect: api.connect,
      addAccount: api.addAccount,
      sendCode: api.sendCode,
      cancelLogin: api.cancelLogin,
      saveAgent: api.saveAgent,
      removeAgent: api.removeAgent,
    },
  });
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/dozo-error-text", () => ({ toastError: api.toastError }));
vi.mock("../../components/ConfirmDialog", () => ({
  ConfirmDialog: ({ title, onConfirm }: { title: ReactNode; onConfirm: () => void }) => (
    <button type="button" data-testid="confirm" onClick={onConfirm}>
      {title}
    </button>
  ),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => `${text}${values[index - 1] ?? ""}${part}`),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@rakazo/ui-web", () => ({
  Button: ({ children, ...props }: ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ htmlFor, children }: { htmlFor: string; children: ReactNode }) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  FieldDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  FieldError: ({ children }: { children: ReactNode }) => <div role="alert">{children}</div>,
  Checkbox: ({
    checked,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
      {...props}
    />
  ),
}));

import { DozoCliAccounts, dozoCliAccountsChanged, useDozoCliProviders } from "./dozo-cli-accounts";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

async function render(node: ReactNode) {
  await act(async () => {
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
}

const tool = (over: Partial<DozoCliTool> = {}): DozoCliTool => ({
  provider: "tool-a",
  name: "Tool A",
  mode: "model",
  found: true,
  signedIn: true,
  connected: false,
  canAdd: false,
  ...over,
});
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((element) => element.textContent === text);
const codeField = () => container.querySelector<HTMLInputElement>('input[aria-label="Code"]');

/** The field a form label names. */
const field = (label: string) => {
  const named = [...container.querySelectorAll("label")].find((l) => l.textContent === label);
  return document.getElementById(named?.htmlFor ?? "") as HTMLInputElement | HTMLTextAreaElement;
};

/** Types into a controlled field the way a person does. */
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const fn of Object.values(api)) fn.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("tools on this computer", () => {
  it("shows nothing where the server lists no tool with something to do", async () => {
    api.list.mockResolvedValue({
      tools: [tool({ found: false, canAdd: true }), tool({ provider: "tool-b", connected: true })],
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("offers an agent that is not installed only its maker's page, in a new tab", async () => {
    api.list.mockResolvedValue({
      tools: [
        tool({
          mode: "agent",
          found: false,
          signedIn: null,
          downloadUrl: "https://tool.example/download",
        }),
      ],
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.querySelector("a")).not.toBeNull());
    const link = container.querySelector("a");
    expect(link?.textContent).toBe("Download");
    expect(link?.getAttribute("href")).toBe("https://tool.example/download");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noreferrer noopener");
    // Nothing to connect while it is missing: Dozo never installs it.
    expect(container.querySelector("button")).toBeNull();
  });

  it("offers an installed agent to connect, with no link to get it", async () => {
    api.list.mockResolvedValue({ tools: [tool({ mode: "agent", signedIn: null })] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Connect")).toBeDefined());
    expect(container.querySelector("a")).toBeNull();
  });

  it("says a tool is not signed in instead of offering it", async () => {
    api.list.mockResolvedValue({ tools: [tool({ signedIn: false })] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.textContent).toBe("Tool ANot signed in"));
    expect(container.querySelector("button")).toBeNull();
  });

  it("connects the person's own sign-in and shows what the server saved", async () => {
    api.list.mockResolvedValue({ tools: [tool()] });
    api.connect.mockImplementation(async () => {
      const saved = { tools: [tool({ connected: true })] };
      api.list.mockResolvedValue(saved);
      return saved;
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Connect")).toBeDefined());
    await act(async () => button("Connect")?.click());
    expect(api.connect).toHaveBeenCalledWith({ provider: "tool-a" });
    await vi.waitFor(() => expect(container.innerHTML).toBe(""));
  });

  it("says so when connecting fails", async () => {
    api.list.mockResolvedValue({ tools: [tool()] });
    const failure = new Error("Sign in first.");
    api.connect.mockRejectedValue(failure);
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Connect")).toBeDefined());
    await act(async () => button("Connect")?.click());
    await vi.waitFor(() =>
      expect(api.toastError).toHaveBeenCalledWith("Could not connect", failure),
    );
  });
});

describe("another account", () => {
  const waiting = (url?: string) =>
    tool({ connected: true, canAdd: true, login: { status: "waiting", ...(url ? { url } : {}) } });

  it("starts the tool's own sign-in, one at a time", async () => {
    api.list.mockResolvedValue({ tools: [tool({ connected: true, canAdd: true })] });
    api.addAccount.mockImplementation(async () => {
      const started = { tools: [waiting()] };
      api.list.mockResolvedValue(started);
      return started;
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Add account")).toBeDefined());
    expect(button("Connect")).toBeUndefined();
    await act(async () => button("Add account")?.click());
    expect(api.addAccount).toHaveBeenCalledWith({ provider: "tool-a" });
    await vi.waitFor(() => expect(codeField()).not.toBeNull());
    expect(button("Add account")).toBeUndefined();
  });

  it("says so when the sign-in cannot start", async () => {
    api.list.mockResolvedValue({ tools: [tool({ connected: true, canAdd: true })] });
    const failure = new Error("Not installed.");
    api.addAccount.mockRejectedValue(failure);
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Add account")).toBeDefined());
    await act(async () => button("Add account")?.click());
    await vi.waitFor(() =>
      expect(api.toastError).toHaveBeenCalledWith("Could not add the account", failure),
    );
  });

  it("opens the address the tool printed in a new tab, and sends the pasted code", async () => {
    api.list.mockResolvedValue({ tools: [waiting("https://sign-in.example/start")] });
    const failure = new Error("That code is not valid.");
    api.sendCode.mockRejectedValue(failure);
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.querySelector("a")).not.toBeNull());
    const link = container.querySelector("a");
    expect(link?.textContent).toBe("Open sign-in page");
    expect(link?.getAttribute("href")).toBe("https://sign-in.example/start");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(button("Send")?.disabled).toBe(true);
    await act(async () => type(codeField() as HTMLInputElement, "abc#123"));
    await act(async () => button("Send")?.click());
    expect(api.sendCode).toHaveBeenCalledWith({ provider: "tool-a", code: "abc#123" });
    await vi.waitFor(() =>
      expect(api.toastError).toHaveBeenCalledWith("Could not send the code", failure),
    );
  });

  it("cancels the sign-in, and says so when it cannot", async () => {
    api.list.mockResolvedValue({ tools: [waiting()] });
    const failure = new Error("down");
    api.cancelLogin.mockRejectedValue(failure);
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Cancel")).toBeDefined());
    await act(async () => button("Cancel")?.click());
    expect(api.cancelLogin).toHaveBeenCalledWith({ provider: "tool-a" });
    await vi.waitFor(() =>
      expect(api.toastError).toHaveBeenCalledWith("Could not cancel", failure),
    );
  });

  it("says why a sign-in ended, and offers to try again", async () => {
    api.list.mockResolvedValue({
      tools: [
        tool({
          connected: true,
          login: { status: "failed", error: "Sign-in did not finish." },
        }),
      ],
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.textContent).toContain("Sign-in did not finish."));
    expect(codeField()).toBeNull();
  });
});

describe("an agent", () => {
  const agent = (over: Partial<DozoCliTool> = {}) =>
    tool({ mode: "agent", signedIn: null, ...over });

  it("says what agent mode means, and connects only once the person agrees", async () => {
    api.list.mockResolvedValue({ tools: [agent()] });
    api.connect.mockResolvedValue({ tools: [agent({ connected: true })] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.textContent).toContain("Agent"));
    await act(async () => button("Connect")?.click());
    expect(api.connect).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="dozo-agent-consent"]')?.textContent).toMatch(
      /^In agent mode the bot works as you/,
    );
    expect(button("Connect")).toBeUndefined();
    await act(async () => button("I agree, connect")?.click());
    expect(api.connect).toHaveBeenCalledWith({ provider: "tool-a", consent: true });
  });

  it("asks to accept the risk to the account first where the agent's maker puts one", async () => {
    api.list.mockResolvedValue({ tools: [agent({ termsRisk: true })] });
    api.connect.mockResolvedValue({ tools: [agent({ termsRisk: true, connected: true })] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Connect")).toBeDefined());
    await act(async () => button("Connect")?.click());
    expect(container.textContent).toContain("I accept this risk.");
    expect(button("I agree, connect")?.disabled).toBe(true);
    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => box?.click());
    expect(button("I agree, connect")?.disabled).toBe(false);
    await act(async () => button("I agree, connect")?.click());
    expect(api.connect).toHaveBeenCalledWith({
      provider: "tool-a",
      consent: true,
      termsConsent: true,
    });
  });

  it("goes back without connecting when the person cancels", async () => {
    api.list.mockResolvedValue({ tools: [agent()] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Connect")).toBeDefined());
    await act(async () => button("Connect")?.click());
    await act(async () => button("Cancel")?.click());
    expect(container.querySelector('[data-testid="dozo-agent-consent"]')).toBeNull();
    expect(button("Connect")).toBeDefined();
    expect(api.connect).not.toHaveBeenCalled();
  });
});

describe("an agent on one of the person's computers", () => {
  const onComputer = (name: string, deviceId: string, over: Partial<DozoCliTool> = {}) =>
    tool({ mode: "agent", signedIn: null, name, deviceId, ...over });

  it("shows one row for each computer, named for both, and connects that computer with no agreement asked here", async () => {
    api.list.mockResolvedValue({
      tools: [
        onComputer("Tool A \u00b7 Laptop", "dev-1"),
        onComputer("Tool A \u00b7 Desktop", "dev-2"),
        // An agent no computer runs: never shown.
        tool({ mode: "agent", signedIn: null, found: false }),
      ],
    });
    api.connect.mockResolvedValue({ tools: [] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.textContent).toContain("Tool A \u00b7 Laptop"));
    expect(container.textContent).toContain("Tool A \u00b7 Desktop");
    expect(container.querySelectorAll("button")).toHaveLength(2);
    const second = container.querySelectorAll("button")[1];
    await act(async () => second?.click());
    expect(container.querySelector('[data-testid="dozo-agent-consent"]')).toBeNull();
    // Even where the maker's terms put the account at risk, that was agreed in the computer's app.
    expect(api.connect).toHaveBeenCalledWith({ provider: "tool-a", deviceId: "dev-2" });
  });

  it("hides a computer once it is connected, and keeps the others", async () => {
    api.list.mockResolvedValue({
      tools: [
        onComputer("Tool A \u00b7 Laptop", "dev-1", { connected: true }),
        onComputer("Tool A \u00b7 Desktop", "dev-2"),
      ],
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(container.textContent).toContain("Desktop"));
    expect(container.textContent).not.toContain("Laptop");
  });
});

describe("an agent of the person's own", () => {
  const own = (over: Partial<DozoCliTool> = {}) =>
    tool({
      mode: "agent",
      signedIn: null,
      provider: "custom-agent-a1",
      name: "My agent",
      custom: { id: "a1", command: "my-agent", args: ["--acp"], envNames: ["MY_KEY"] },
      ...over,
    });

  it("is offered only where the server allows it, and saves what the form says", async () => {
    api.list.mockResolvedValue({ tools: [], canAddAgent: true });
    api.saveAgent.mockImplementation(async () => {
      const saved = { tools: [own()], canAddAgent: true };
      api.list.mockResolvedValue(saved);
      return saved;
    });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Add agent")).toBeDefined());
    await act(async () => button("Add agent")?.click());
    expect(button("Add")?.disabled).toBe(true);
    await act(async () => {
      type(field("Name"), " My agent ");
      type(field("Command"), "my-agent");
      type(field("Arguments, one per line"), "--acp\n\n--model fast\n");
      type(field("Environment variable names"), "MY_KEY, OTHER_KEY MY_KEY");
    });
    await act(async () => button("Add")?.click());
    expect(api.saveAgent).toHaveBeenCalledWith({
      name: "My agent",
      command: "my-agent",
      args: ["--acp", "--model fast"],
      envNames: ["MY_KEY", "OTHER_KEY"],
    });
    await vi.waitFor(() => expect(field("Name")).toBeNull());
    expect(container.textContent).toContain("My agent");
  });

  it("keeps the form from saving a variable name the server would refuse", async () => {
    api.list.mockResolvedValue({ tools: [], canAddAgent: true });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Add agent")).toBeDefined());
    await act(async () => button("Add agent")?.click());
    await act(async () => {
      type(field("Name"), "My agent");
      type(field("Command"), "my-agent");
      type(field("Environment variable names"), "my_key");
    });
    expect(button("Add")?.disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("stays listed once connected, and edits it under its id, saying when it must connect again", async () => {
    api.list.mockResolvedValue({ tools: [own({ connected: true })], canAddAgent: false });
    api.saveAgent.mockResolvedValue({ tools: [own({ connected: false })], canAddAgent: false });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Edit")).toBeDefined());
    expect(button("Add agent")).toBeUndefined();
    await act(async () => button("Edit")?.click());
    expect(field("Command").value).toBe("my-agent");
    expect(field("Arguments, one per line").value).toBe("--acp");
    await act(async () => type(field("Name"), "Renamed"));
    expect(container.textContent).not.toContain("connecting again");
    await act(async () => type(field("Command"), "/opt/agent/bin/agent"));
    expect(container.textContent).toContain("connecting again");
    await act(async () => button("Save")?.click());
    expect(api.saveAgent).toHaveBeenCalledWith({
      id: "a1",
      name: "Renamed",
      command: "/opt/agent/bin/agent",
      args: ["--acp"],
      envNames: ["MY_KEY"],
    });
  });

  it("is removed only once the person confirms", async () => {
    api.list.mockResolvedValue({ tools: [own()] });
    api.removeAgent.mockResolvedValue({ tools: [] });
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Edit")).toBeDefined());
    await act(async () => button("Edit")?.click());
    await act(async () => button("Remove")?.click());
    expect(api.removeAgent).not.toHaveBeenCalled();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="confirm"]')?.click(),
    );
    expect(api.removeAgent).toHaveBeenCalledWith({ id: "a1" });
  });

  it("says so when the server refuses it", async () => {
    api.list.mockResolvedValue({ tools: [own()] });
    const failure = new Error("Not found on this computer.");
    api.saveAgent.mockRejectedValue(failure);
    await render(<DozoCliAccounts />);
    await vi.waitFor(() => expect(button("Edit")).toBeDefined());
    await act(async () => button("Edit")?.click());
    await act(async () => button("Save")?.click());
    await vi.waitFor(() =>
      expect(api.toastError).toHaveBeenCalledWith("Could not save the agent", failure),
    );
    expect(field("Name")).not.toBeNull();
  });
});

it("names the providers connected only from here", async () => {
  api.list.mockResolvedValue({ tools: [tool(), tool({ provider: "tool-b", found: false })] });
  const seen: string[][] = [];
  function Probe() {
    seen.push([...useDozoCliProviders()]);
    return null;
  }
  await render(<Probe />);
  await vi.waitFor(() => expect(seen.at(-1)).toEqual(["tool-a", "tool-b"]));
  expect(seen[0]).toEqual([]);
});

it("reads the tools again on the signal, and nothing else", async () => {
  const other = new QueryClient();
  other.setQueryData(["dozoCliAccounts", "user-1"], { tools: [] });
  other.setQueryData([["models", "credentials"]], []);
  await dozoCliAccountsChanged(other);
  expect(other.getQueryState(["dozoCliAccounts", "user-1"])?.isInvalidated).toBe(true);
  expect(other.getQueryState([["models", "credentials"]])?.isInvalidated).toBe(false);
});

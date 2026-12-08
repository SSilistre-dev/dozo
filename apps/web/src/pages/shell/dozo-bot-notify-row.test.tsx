// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), toastError: vi.fn() }));

vi.mock("../../lib/query/rpc", () => {
  const rpc = { dozoNotifyLevels: { bot: { get: api.get, set: api.set } } };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => "space-1",
  };
});
vi.mock("../../lib/dozo-error-text", () => ({ toastError: api.toastError }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray) => strings.join(""),
  }),
}));
vi.mock("./bots/bot-settings-sections", () => ({
  SwitchRow: ({
    label,
    checked,
    disabled,
    onChange,
  }: {
    label: ReactNode;
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
  }) => (
    <label>
      {label}
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  ),
}));

import { QueryUserProvider } from "../../lib/query/query";
import { DozoBotNotifyRow } from "./dozo-bot-notify-row";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-1">
          <DozoBotNotifyRow botId="bot-1" spaceId="space-1" />
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get.mockReset().mockResolvedValue({ neededOnly: false });
  api.set.mockReset().mockImplementation(async ({ neededOnly }) => ({ neededOnly }));
  api.toastError.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("DozoBotNotifyRow", () => {
  it("shows replies on and narrows the bot to what needs its person", async () => {
    await render();
    await vi.waitFor(() => expect(container.textContent).toContain("Only when I'm needed"));
    const box = container.querySelector<HTMLInputElement>("input")!;
    expect(box.checked).toBe(false);
    await act(async () => box.click());
    expect(api.set).toHaveBeenCalledWith({ botId: "bot-1", neededOnly: true });
  });

  it("shows nothing until the setting is read", async () => {
    api.get.mockRejectedValue(new Error("no"));
    await render();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("says so when the save fails", async () => {
    api.set.mockRejectedValue(new Error("no"));
    await render();
    await vi.waitFor(() => expect(container.querySelector("input")).not.toBeNull());
    await act(async () => container.querySelector<HTMLInputElement>("input")!.click());
    await vi.waitFor(() => expect(api.toastError).toHaveBeenCalled());
  });
});

// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), toastError: vi.fn() }));

vi.mock("../../lib/query/rpc", () => {
  const rpc = { dozoBotTrust: { get: api.get, set: api.set } };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => "space-1",
  };
});
vi.mock("../../lib/dozo-error-text", () => ({ toastError: api.toastError }));
vi.mock("@rakazo/ui-web", () => ({
  OptionSelect: ({
    options,
    value,
    onValueChange,
    ...props
  }: {
    options: { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
  } & Omit<ComponentProps<"select">, "value" | "onChange">) => (
    <select {...props} value={value} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

import { QueryUserProvider } from "../../lib/query/query";
import { DozoBotTrustRow } from "./dozo-bot-trust-row";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-1">
          <DozoBotTrustRow botId="bot-1" spaceId="space-1" />
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(container.querySelector("select")).not.toBeNull());
  return container.querySelector("select")!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get.mockReset().mockResolvedValue({ level: "default", canChange: true });
  api.set.mockReset().mockImplementation(async ({ level }) => ({ level, canChange: true }));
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

describe("DozoBotTrustRow", () => {
  it("shows the server's level and saves the one picked", async () => {
    const select = await render();
    expect(select.value).toBe("default");
    expect(select.disabled).toBe(false);
    // The save marks the level stale, so the row reads it again from the server.
    api.get.mockResolvedValue({ level: "trusted", canChange: true });
    await act(async () => {
      select.value = "trusted";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api.set).toHaveBeenCalledWith({ botId: "bot-1", level: "trusted" });
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Acts without asking. Block rules still apply."),
    );
  });

  it("offers Trusted only where the organization allows it, or to take it away", async () => {
    api.get.mockResolvedValue({ level: "trusted", canChange: true, canTrust: false });
    const select = await render();
    const values = () => [...select.options].map((option) => option.value);
    expect(values()).toEqual(["default", "always_ask", "trusted"]);
    expect(container.textContent).not.toContain("Acts without asking");
    api.get.mockResolvedValue({ level: "default", canChange: true, canTrust: false });
    await act(async () => {
      select.value = "default";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(api.set).toHaveBeenCalledWith({ botId: "bot-1", level: "default" });
    await vi.waitFor(() => expect(values()).toEqual(["default", "always_ask"]));
  });

  it("says so when the save fails", async () => {
    api.set.mockRejectedValue(new Error("no"));
    const select = await render();
    await act(async () => {
      select.value = "always_ask";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(() => expect(api.toastError).toHaveBeenCalled());
  });

  it("only shows the level to someone who cannot change it", async () => {
    api.get.mockResolvedValue({ level: "always_ask", canChange: false });
    const select = await render();
    expect(select.value).toBe("always_ask");
    expect(select.disabled).toBe(true);
  });
});

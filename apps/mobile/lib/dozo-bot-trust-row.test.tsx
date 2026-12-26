// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Save = {
  save: (input: string, send: unknown) => Promise<unknown>;
  onFailed?: (error: Error) => unknown;
};

const api = vi.hoisted(() => ({
  state: undefined as { level: string; canChange: boolean; canTrust?: boolean } | undefined,
  send: vi.fn(),
  alert: vi.fn(),
  pending: undefined as string | undefined,
  signals: [] as Array<() => unknown>,
  invalidate: vi.fn(),
}));

vi.mock("react-native", () => ({ Alert: { alert: api.alert } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: api.state }) }));
vi.mock("./api/user-error", () => ({
  errorText: (error: Error, fallback: string) => error.message || fallback,
}));
vi.mock("./api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown) => {
    api.signals.push(read);
  },
}));
vi.mock("./native/native", () => ({ useResolvedAppearance: () => "dark" }));
vi.mock("./query/query", () => ({
  queryClient: { invalidateQueries: api.invalidate },
  rpcQuery: (proc: string, input?: unknown) => ({ queryKey: [proc, input] }),
  useSave: (options: Save) => ({
    pending: api.pending !== undefined,
    input: api.pending,
    run: (input: string) =>
      options.save(input, api.send).catch((error: Error) => options.onFailed?.(error)),
  }),
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: (props: {
    actions: { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    children: ReactNode;
  }) => (
    <div>
      {props.children}
      {props.actions.map((action) => (
        <button
          type="button"
          key={action.id}
          onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsRow: (props: { title: string; value: string; detail?: string }) => (
    <p>{[props.title, props.value, props.detail].filter(Boolean).join(" | ")}</p>
  ),
}));

import { DozoBotTrustRow } from "../components/dozo-bot-trust-row";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  i18n.load("en", {});
  i18n.activate("en");
  api.state = { level: "default", canChange: true };
  api.send.mockReset().mockResolvedValue({});
  api.alert.mockReset();
  api.pending = undefined;
  api.invalidate.mockReset();
  api.signals = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const render = () => act(async () => root.render(<DozoBotTrustRow botId="bot-1" />));
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === label);

describe("DozoBotTrustRow", () => {
  it("shows the server's level and saves a stricter one at once", async () => {
    api.state = { level: "trusted", canChange: true };
    await render();
    expect(container.querySelector("p")?.textContent).toContain("Approvals | Trusted");
    await act(async () => button("Always ask")?.click());
    expect(api.alert).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledWith("dozoBotTrust/set", {
      botId: "bot-1",
      level: "always_ask",
    });
  });

  it("asks before trusting the bot, and Cancel sends nothing", async () => {
    await render();
    await act(async () => button("Trusted")?.click());
    expect(api.send).not.toHaveBeenCalled();
    const [title, message, buttons] = api.alert.mock.calls[0] as [
      string,
      string,
      { text: string; style?: string; onPress?: () => unknown }[],
    ];
    expect(title).toBe("Trust this bot?");
    expect(message).toBe(
      "For your own requests, it acts without asking, except for purchases and saved cards.",
    );
    expect(buttons.map((choice) => choice.text)).toEqual(["Cancel", "Trust"]);
    expect(buttons[0]).toEqual({ text: "Cancel", style: "cancel" });
    expect(container.querySelector("p")?.textContent).toBe("Approvals | Default");
    await act(async () => buttons[1]!.onPress?.());
    expect(api.send).toHaveBeenCalledWith("dozoBotTrust/set", {
      botId: "bot-1",
      level: "trusted",
    });
  });

  it("only shows the level to someone who cannot change it, with what trusted means", async () => {
    api.state = { level: "trusted", canChange: false };
    await render();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.textContent).toBe(
      "Approvals | Trusted | Acts without asking. Block rules still apply.",
    );
  });

  it("offers Trusted only where the organization allows it, or to take it away", async () => {
    api.state = { level: "default", canChange: true, canTrust: false };
    await render();
    expect(button("Trusted")).toBeUndefined();
    api.state = { level: "trusted", canChange: true, canTrust: false };
    await render();
    expect(container.querySelector("p")?.textContent).toBe("Approvals | Trusted");
    await act(async () => button("Trusted")?.click());
    expect(api.send).not.toHaveBeenCalled();
    await act(async () => button("Default")?.click());
    expect(api.send).toHaveBeenCalledWith("dozoBotTrust/set", {
      botId: "bot-1",
      level: "default",
    });
  });

  it("reads again on a roster signal and shows nothing before the first read", async () => {
    await render();
    api.signals.at(-1)?.();
    expect(api.invalidate).toHaveBeenCalledWith({
      queryKey: ["dozoBotTrust/get", { botId: "bot-1" }],
    });
    api.state = undefined;
    await render();
    expect(container.textContent).toBe("");
  });

  it("shows what a save in flight sends", async () => {
    api.pending = "always_ask";
    await render();
    expect(container.querySelector("p")?.textContent).toBe("Approvals | Always ask");
  });

  it("says so when the save fails", async () => {
    api.send.mockRejectedValue(new Error("no"));
    await render();
    await act(async () => button("Always ask")?.click());
    expect(api.alert).toHaveBeenCalledWith("no");
  });
});

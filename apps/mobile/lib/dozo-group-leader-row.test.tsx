// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Save = {
  target?: unknown;
  save: (input: string | null, send: unknown) => Promise<unknown>;
  stale?: unknown[];
  onFailed?: (error: Error) => unknown;
};
const api = vi.hoisted(() => ({
  leader: undefined as { botId: string | null } | undefined,
  reads: [] as unknown[],
  send: vi.fn(),
  alert: vi.fn(),
  saves: [] as Save[],
  pending: false,
  input: undefined as string | null | undefined,
  invalidate: vi.fn(),
  onRoster: undefined as (() => unknown) | undefined,
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.flatMap((part, index) => [part, values[index] ?? ""]).join(""),
  }),
}));
vi.mock("react-native", () => ({
  Alert: { alert: api.alert },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: api.leader }) }));
vi.mock("./api/roster-signals", () => ({
  useRosterSignals: (onSignal: () => unknown) => {
    api.onRoster = onSignal;
  },
}));
vi.mock("./api/user-error", () => ({
  errorText: (error: Error, fallback: string) => error.message || fallback,
}));
vi.mock("./query/query", () => ({
  queryClient: { invalidateQueries: api.invalidate },
  rpcQuery: (proc: string, input?: unknown, spaceId?: string) => {
    api.reads.push([proc, input, spaceId]);
    return { queryKey: [proc, input] };
  },
  useSave: (options: Save) => {
    api.saves.push(options);
    return {
      pending: api.pending,
      input: api.input,
      run: (input: string | null) =>
        options.save(input, api.send).catch((error: Error) => options.onFailed?.(error)),
    };
  },
}));
vi.mock("../components/settings/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../components/ui/menu-picker", () => ({
  MenuPicker: (props: {
    label: string;
    choices: Array<{ key: string; label: string }>;
    value: string;
    disabled?: boolean;
    onChange: (key: string) => void;
  }) => (
    <fieldset aria-label={props.label} disabled={props.disabled} data-value={props.value}>
      {props.choices.map((choice) => (
        <button key={choice.key} type="button" onClick={() => props.onChange(choice.key)}>
          {choice.label}
        </button>
      ))}
    </fieldset>
  ),
}));

import { DozoGroupLeaderRow } from "../components/dozo-group-leader-row";

const members = [
  { botId: "bot-1", name: "Sora" },
  { botId: "bot-2", name: "Kumo" },
];
const target = { scope: "space" as const, spaceId: "space-1" };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render() {
  await act(async () =>
    root.render(<DozoGroupLeaderRow groupId="group-1" members={members} target={target} />),
  );
}
const picker = () => container.querySelector("fieldset");
const choice = (label: string) =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === label)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  api.leader = { botId: null };
  api.reads = [];
  api.saves = [];
  api.pending = false;
  api.input = undefined;
  api.send.mockReset();
  api.alert.mockReset();
  api.invalidate.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DozoGroupLeaderRow", () => {
  it("offers None and the group's members, showing the saved leader, read in the group's Space", async () => {
    api.leader = { botId: "bot-2" };
    await render();
    expect(picker()?.getAttribute("aria-label")).toBe("Leader");
    expect(picker()?.dataset.value).toBe("bot-2");
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "None",
      "Sora",
      "Kumo",
    ]);
    expect(api.reads).toContainEqual(["dozoGroupLeader/get", { groupId: "group-1" }, "space-1"]);
  });

  it("saves a picked member, and None as no leader, in the group's Space", async () => {
    api.send.mockResolvedValue({ botId: null });
    await render();
    await act(async () => choice("Sora").click());
    await act(async () => choice("None").click());
    expect(api.send.mock.calls).toEqual([
      ["dozoGroupLeader/set", { groupId: "group-1", botId: "bot-1" }],
      ["dozoGroupLeader/set", { groupId: "group-1", botId: null }],
    ]);
    expect(api.saves.at(-1)?.target).toEqual(target);
    expect(api.saves.at(-1)?.stale).toEqual([["dozoGroupLeader/get", { groupId: "group-1" }]]);
  });

  it("shows the leader being saved and holds the menu until it is done", async () => {
    api.leader = { botId: "bot-1" };
    api.pending = true;
    api.input = null;
    await render();
    expect(picker()?.dataset.value).toBe("");
    expect(picker()?.disabled).toBe(true);
  });

  it("says why the server refused the leader", async () => {
    api.send.mockRejectedValue(new Error("That bot is not in this group."));
    await render();
    await act(async () => choice("Kumo").click());
    expect(api.alert).toHaveBeenCalledWith("That bot is not in this group.");
  });

  it("reads the leader again on a roster signal", async () => {
    await render();
    api.onRoster?.();
    expect(api.invalidate).toHaveBeenCalledWith({
      queryKey: ["dozoGroupLeader/get", { groupId: "group-1" }],
    });
  });

  it("shows nothing until the leader is read", async () => {
    api.leader = undefined;
    await render();
    expect(container.innerHTML).toBe("");
  });
});

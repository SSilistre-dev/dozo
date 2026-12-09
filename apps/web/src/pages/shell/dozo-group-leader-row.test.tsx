// @vitest-environment jsdom
import type { Group } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));

vi.mock("../../lib/query/rpc", () => {
  const rpc = { dozoGroupLeader: { set: api.set } };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof Query>()),
  useSpaceQueries: () => ({
    dozoGroupLeader: {
      get: {
        key: () => ["leader"],
        queryOptions: () => ({ queryKey: ["leader"], queryFn: () => api.get() }),
      },
    },
  }),
}));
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

import type * as Query from "../../lib/query/query";
import { DozoGroupLeaderRow } from "./dozo-group-leader-row";

const group = {
  id: "group-1",
  members: [
    { botId: "bot-2", name: "Writer", color: "green" },
    { botId: "bot-1", name: "Researcher", color: "blue" },
  ],
} as Group;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const select = () => container.querySelector<HTMLSelectElement>("select");

async function loaded() {
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DozoGroupLeaderRow group={group} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(select()?.disabled).toBe(false));
}

async function choose(value: string) {
  await act(async () => {
    const node = select()!;
    node.value = value;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get.mockReset().mockResolvedValue({ botId: null });
  api.set.mockReset().mockImplementation(async ({ botId }) => {
    api.get.mockResolvedValue({ botId });
    return { botId };
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("offers None and the members in their order, named by its label", async () => {
  await loaded();
  expect([...select()!.options].map((option) => option.text)).toEqual([
    "None",
    "Writer",
    "Researcher",
  ]);
  expect(select()!.value).toBe("none");
  expect(container.querySelector(`label[for="${select()!.id}"]`)?.textContent).toBe("Leader");
});

it("saves the chosen member, and None as no leader", async () => {
  await loaded();
  await choose("bot-1");
  expect(api.set).toHaveBeenCalledWith({ groupId: "group-1", botId: "bot-1" });
  await vi.waitFor(() => expect(select()!.value).toBe("bot-1"));
  await choose("none");
  expect(api.set).toHaveBeenLastCalledWith({ groupId: "group-1", botId: null });
});

it("says so beside the picker when the save fails", async () => {
  api.set.mockRejectedValue(new Error("down"));
  await loaded();
  await choose("bot-2");
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
  expect(select()!.value).toBe("none");
});

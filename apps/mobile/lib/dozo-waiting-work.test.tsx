// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  rpc: vi.fn(),
  roster: [] as { read: () => unknown; enabled: boolean }[],
  changes: [] as { kind: string; onChange: () => unknown; enabled: boolean }[],
}));

vi.mock("./api/roster-signals", () => ({
  useRosterSignals: (read: () => unknown, enabled: boolean) => {
    api.roster.push({ read, enabled });
  },
  useSpaceChanges: (kind: string, onChange: () => unknown, enabled: boolean) => {
    api.changes.push({ kind, onChange, enabled });
  },
}));
vi.mock("./query/query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    rpcQuery: (proc: string) => ({ queryKey: [proc], queryFn: () => api.rpc(proc) }),
  };
});

import { useDozoWaitingWork } from "./dozo-waiting-work";
import { queryClient } from "./query/query";

const summary = (count: number) => ({ approvals: { count, items: [] }, unreadChats: 1 });

let root: Root;
let seen: ReturnType<typeof useDozoWaitingWork> | undefined;
function Probe({ enabled }: { enabled: boolean }) {
  seen = useDozoWaitingWork(enabled);
  return null;
}
const show = async (enabled: boolean) => {
  await act(async () => root.render(<Probe enabled={enabled} />));
  await act(() => flush());
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.rpc.mockReset();
  api.roster = [];
  api.changes = [];
  seen = undefined;
  queryClient.clear();
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
});

it("reads the summary once, then again on a roster or runs signal", async () => {
  api.rpc.mockResolvedValueOnce(summary(1));
  await show(true);
  expect(api.rpc.mock.calls).toEqual([["dozoWaitingWork/summary"]]);
  expect(seen?.data).toEqual(summary(1));
  expect(api.roster.at(-1)?.enabled).toBe(true);
  expect(api.changes.at(-1)).toMatchObject({ kind: "runs", enabled: true });

  api.rpc.mockResolvedValueOnce(summary(2));
  await act(async () => {
    await api.roster.at(-1)?.read();
  });
  expect(api.rpc).toHaveBeenCalledTimes(2);
  await act(() => vi.waitFor(() => expect(seen?.data).toEqual(summary(2))));

  api.rpc.mockResolvedValueOnce(summary(3));
  await act(async () => {
    await api.changes.at(-1)?.onChange();
  });
  expect(api.rpc).toHaveBeenCalledTimes(3);
  await act(() => vi.waitFor(() => expect(seen?.data).toEqual(summary(3))));
});

it("reads nothing and listens to nothing while off", async () => {
  await show(false);
  expect(api.rpc).not.toHaveBeenCalled();
  expect(api.roster.at(-1)?.enabled).toBe(false);
  expect(api.changes.at(-1)?.enabled).toBe(false);
});

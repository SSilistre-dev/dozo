// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { RoutineRun } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { QueryUserProvider, spaceQueries } from "../../lib/query/query";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { RoutineRunHistory } from "./RoutineRunHistory";

const api = vi.hoisted(() => ({ me: vi.fn(), routines: { history: vi.fn() } }));
vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));

it("keeps provider diagnostics out of routine history until an admin is known and after access is revoked", async () => {
  const error =
    '403: {"message":"Key limit exceeded (weekly limit). Manage it using https://example.test/keys/example.","metadata":{"limit_source":"openrouter_key_limit"}}';
  const run: RoutineRun = {
    id: "failed",
    botId: "bot",
    groupId: null,
    status: "failed",
    error,
    createdAt: "2026-01-02T12:00:00Z",
    startedAt: "2026-01-02T12:00:00Z",
    lateSince: null,
    completedAt: "2026-01-02T12:01:22Z",
    messageId: null,
  };
  const userId = "reader";
  const member = { userId, isAdmin: false };
  const identity = deferred<typeof member>();
  api.me.mockReturnValueOnce(identity.promise);
  api.routines.history.mockResolvedValue({ runs: [run], nextCursor: null });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  notifyManager.setNotifyFunction((notify) => act(notify));
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createQueryRoot(host);
  const me = spaceQueries(userId, null).me.queryKey();
  const expectSummaryOnly = () => {
    expect(host.textContent).toContain("weekly limit");
    expect(host.textContent).not.toContain("example.test");
    expect(host.querySelector('[data-slot="disclosure"],pre')).toBeNull();
  };
  const changeRole = async (isAdmin: boolean) => {
    api.me.mockResolvedValue({ userId, isAdmin });
    await act(() => root.queryClient.invalidateQueries({ queryKey: me, exact: true }));
  };
  const render = (account: string | null) =>
    act(async () =>
      root.render(
        <I18nProvider i18n={i18n}>
          <QueryUserProvider value={account}>
            <MemoryRouter>
              <RoutineRunHistory routineId="routine" />
            </MemoryRouter>
          </QueryUserProvider>
        </I18nProvider>,
      ),
    );
  try {
    await render(null);
    await vi.waitFor(expectSummaryOnly);
    expect(api.me).not.toHaveBeenCalled();
    await render(userId);
    await vi.waitFor(() => expect(api.me).toHaveBeenCalledOnce());
    expectSummaryOnly();
    await act(async () => identity.resolve(member));
    await vi.waitFor(() => expect(root.queryClient.getQueryData(me)).toEqual(member));
    expectSummaryOnly();
    await changeRole(true);
    await vi.waitFor(() => expect(host.querySelector("pre")?.textContent).toBe(error));
    const toggle = host.querySelector<HTMLButtonElement>('[data-slot="disclosure"] button');
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    await changeRole(false);
    await vi.waitFor(expectSummaryOnly);
  } finally {
    act(() => root.unmount());
    root.queryClient.clear();
    host.remove();
    notifyManager.setNotifyFunction((notify) => notify());
    vi.unstubAllGlobals();
  }
});

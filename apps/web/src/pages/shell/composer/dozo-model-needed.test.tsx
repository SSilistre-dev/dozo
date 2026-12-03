// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import { MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";

const me = vi.fn();
vi.mock("../../../lib/query/rpc", () => {
  const rpc = { me: () => me() };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});

const { DozoModelNeeded } = await import("./dozo-model-needed");

const bot = { id: "bot-1", modelId: null } as unknown as Bot;
const onOpen = vi.fn();
let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

async function shown(props: { bot?: Bot; said?: boolean } = {}) {
  await act(async () =>
    root.render(
      <DozoModelNeeded
        bot={"bot" in props ? props.bot : bot}
        said={!!props.said}
        onOpen={onOpen}
      />,
    ),
  );
  return container.querySelector<HTMLButtonElement>("[data-testid=dozo-model-needed]");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  me.mockResolvedValue({ needsModel: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createQueryRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("says a model is needed before a send is tried, and opens Models", async () => {
  const link = await vi.waitUntil(() => shown());
  expect(link.textContent).toBe(MODEL_REQUIRED_SEND_ERROR);
  act(() => link.click());
  expect(onOpen).toHaveBeenCalledOnce();
});

it("leaves when the account read says a model is connected", async () => {
  await vi.waitUntil(() => shown());
  me.mockResolvedValue({ needsModel: false });
  await act(() => root.queryClient.invalidateQueries());
  expect(await shown()).toBeNull();
});

it("stays out of a group, a bot with its own model, and a composer that already says it", async () => {
  await vi.waitUntil(() => shown());
  expect(await shown({ bot: undefined })).toBeNull();
  expect(await shown({ bot: { ...bot, modelId: "own" } })).toBeNull();
  expect(await shown({ said: true })).toBeNull();
});

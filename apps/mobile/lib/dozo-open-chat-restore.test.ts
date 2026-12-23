import { expect, it, vi } from "vitest";

vi.mock("expo-router/react-navigation", () => ({
  CommonActions: { reset: (payload: unknown) => ({ type: "RESET", payload }) },
}));
vi.mock("./api/api", () => ({ selectedSpaceId: () => "space-a" }));

type Route = { name: string; key: string; params?: object };
// Expo Router keeps the app's stack inside its own root navigator.
const navigator = { stale: false, type: "stack", routeKeySeq: 1 };
const list = { name: "index", key: "index-0" };

/** One app process: its own module state over the storage the last one left. */
async function launch() {
  vi.resetModules();
  const { loadOpenChat, restoreOpenChat } = await import("./navigation/open-chat");
  const { restoredChatMissing } = await import("./navigation/restored-chat");
  await loadOpenChat();
  let routes: Route[] = [list];
  let changed = () => {};
  const go = async (next: Omit<Route, "key">[]) => {
    routes = next.map((route, index) => ({ ...route, key: `${route.name}-${index}` }));
    changed();
    await vi.dynamicImportSettled();
  };
  restoreOpenChat({
    getRootState: () => ({
      ...navigator,
      key: "root",
      index: 0,
      routeNames: ["__root"],
      routes: [
        {
          name: "__root",
          key: "slot",
          state: {
            ...navigator,
            key: "app-stack",
            index: routes.length - 1,
            routeNames: ["index", "thread", "group-thread"],
            routes,
          },
        },
      ],
    }),
    addListener: (_: string, listener: () => void) => {
      changed = listener;
      return () => {};
    },
    dispatch: (action: { payload: { routes: Route[] } }) => void go(action.payload.routes),
  } as never);
  await vi.dynamicImportSettled();
  return { go, restoredChatMissing, shown: () => routes.map(({ params }) => params) };
}

it("reopens a bot's extra chat, and leaves it when that chat is gone, not when the main one is", async () => {
  const params = { botId: "bot-1", chatId: "chat-1", name: "Writer" };
  await (await launch()).go([list, { name: "thread", params }]);
  const next = await launch();
  expect(next.shown()).toEqual([undefined, { ...params, spaceId: "space-a" }]);
  next.restoredChatMissing("bot-1");
  expect(next.shown()).toHaveLength(2);
  next.restoredChatMissing("chat-1");
  expect(next.shown()).toHaveLength(1);
});

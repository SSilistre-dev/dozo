// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { SpaceBot } from "@rakazo/contracts";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({ menu: null as { dozoTrust?: { extraChats?: boolean } } | null }));

vi.mock("../../../lib/query/rpc", () => ({ rpcForSpace: () => ({}) }));
vi.mock("./bot-context-menu", () => ({
  BotContextMenu: (props: NonNullable<typeof shown.menu>) => {
    shown.menu = props;
    return null;
  },
}));

import { ChatContextMenu } from "./chat-context-menu";

let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  shown.menu = null;
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  ["shared", true],
  ["private", false],
] as const)("tells a %s bot's row menu whether it offers New chat: %s", async (mode, offered) => {
  const props = {
    bot: { id: "bot-1", spaceId: "space-1", name: "Ada", conversationMode: mode } as SpaceBot,
    sections: [],
    spaceId: "space-1",
    rpc: {},
    read: {},
    dialogs: {},
  } as unknown as ComponentProps<typeof ChatContextMenu>;
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <ChatContextMenu {...props} />
      </I18nProvider>,
    ),
  );
  await vi.waitFor(() => expect(shown.menu?.dozoTrust?.extraChats).toBe(offered));
});

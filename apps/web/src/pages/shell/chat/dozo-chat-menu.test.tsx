// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { SpaceBot } from "@rakazo/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../lib/query/rpc", () => ({ rpcForSpace: () => ({}) }));
vi.mock("../dozo-chat-export-menu", () => ({ DozoChatExportMenu: () => null }));
vi.mock("../dozo-trust-bot", () => ({ DozoTrustBotItem: () => null }));
vi.mock("../dozo-bot-chats", () => ({
  DozoNewChatItem: ({ botId }: { botId: string }) => <div>New chat with {botId}</div>,
}));
// The menu's parts need an open menu around them; what the menu lists does not.
vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ...(await importOriginal<object>()),
    ContextMenuContent: Part,
    ContextMenuItem: Part,
    ContextMenuSeparator: () => null,
    ContextMenuSub: Part,
    ContextMenuSubContent: Part,
    ContextMenuSubTrigger: Part,
  };
});

import { ChatContextMenu } from "./chat-context-menu";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  ["shared", true],
  ["private", false],
] as const)("offers New chat in a %s bot's row menu: %s", async (mode, offered) => {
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
  // The menu loads on first use.
  await vi.waitFor(() => expect(container.textContent).toContain("Pin"));
  expect(container.textContent?.includes("New chat with bot-1")).toBe(offered);
});

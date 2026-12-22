// @vitest-environment jsdom

import type { ComponentProps } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offerComposerText, subscribeComposerOffer } from "../../../lib/composer/composer-draft";
import { chatThreadKey, setDozoOpenChat, shownBotThreadId } from "../../../lib/dozo-open-chat";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { ChatComposerArea } from "./chat-composer-area";

// Runs on the branded tree, where the rules that give an extra chat its own draft have applied.
vi.mock("./dozo-model-needed", () => ({ DozoModelNeeded: () => null }));
vi.mock("./dozo-queue-composer", () => ({
  Composer: ({ draftKey }: { draftKey: string }) => <textarea data-draft-key={draftKey} />,
}));

type Props = ComponentProps<typeof ChatComposerArea>;

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

async function show(activeSnapshot: { botId: string; threadId: string } | null) {
  await act(async () =>
    root.render(
      <ChatComposerArea
        {...({
          composer: { replyTarget: null },
          active: { id: "bot-1", name: "Chief", threadId: "main-1" },
          activeSnapshot,
          modelPicker: null,
        } as unknown as Props)}
      />,
    ),
  );
  return container.querySelector("textarea")!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createQueryRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setDozoOpenChat(null);
  vi.unstubAllGlobals();
});

it("keeps what was typed in an extra chat when the chat's first read arrives", async () => {
  setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
  const composer = await show(null);
  composer.value = "Plan the garden";
  expect((await show({ botId: "bot-1", threadId: "chat-1" })).value).toBe("Plan the garden");
});

it("hands what a card or Skills offers to the extra chat on screen", async () => {
  setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
  const { draftKey } = (await show(null)).dataset;
  expect(chatThreadKey("bot:bot-1", shownBotThreadId("bot-1", null, "main-1"))).toBe(draftKey);
  const offered = vi.fn();
  const stop = subscribeComposerOffer(draftKey!, offered);
  offerComposerText("bot:bot-1", "Four options, please");
  stop();
  expect(offered).toHaveBeenCalledWith("Four options, please");
});

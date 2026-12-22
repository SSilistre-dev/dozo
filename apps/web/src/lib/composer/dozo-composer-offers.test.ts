import { chatThreadKey, composerDraftKey } from "@rakazo/core";
import { afterEach, expect, it, vi } from "vitest";
import { dozoDraftKey, setDozoOpenChat } from "../dozo-open-chat";
import { forwardComposerOffers, offerComposerText, subscribeComposerOffer } from "./composer-draft";

// Runs on the branded tree only: a brand rule makes the forward listen where cards offer.

afterEach(() => setDozoOpenChat(null));

it("hands what a card in an extra chat offers to that chat's composer", () => {
  setDozoOpenChat({ botId: "bot-1", chatId: "chat-1" });
  // The keys as chat-composer-area.tsx makes them, and as the cards do.
  const chatKey = dozoDraftKey("bot:bot-1", "bot-1");
  const draftKey = chatThreadKey(chatKey, "chat-1");
  const extra = vi.fn();
  const main = vi.fn();
  const stops = [
    subscribeComposerOffer(draftKey, extra),
    subscribeComposerOffer("bot:bot-1:main", main),
    forwardComposerOffers(chatKey, draftKey),
  ];
  offerComposerText(composerDraftKey({ botId: "bot-1" }), "Buy the trowel");
  for (const stop of stops) stop();
  expect(extra.mock.calls).toEqual([["Buy the trowel"]]);
  expect(main).not.toHaveBeenCalled();
});

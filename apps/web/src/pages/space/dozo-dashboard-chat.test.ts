import { expect, it } from "vitest";
import { dozoDashboardChat } from "./dozo-dashboard-chat";

const card = { botId: "bot", groupId: null, threadId: "extra&x=1" };

it("opens an extra chat from the card itself and gives its actions no main bot id", () => {
  const chat = dozoDashboardChat({ ...card, chatId: card.threadId });
  expect(chat).toStrictEqual({
    target: { chatBotId: "bot", chatId: "extra&x=1" },
    href: "/app/bot?chat=extra%26x%3D1",
  });
});

it("does not infer an extra chat from the thread id of a main or group card", () => {
  expect(dozoDashboardChat(card)).toStrictEqual({ target: { botId: "bot" }, href: "/app/bot" });
  expect(dozoDashboardChat({ ...card, groupId: "group" })).toStrictEqual({
    target: { groupId: "group" },
    href: "/app/g/group",
  });
});

it("refuses an ambiguous extra chat instead of targeting a different card", () => {
  expect(dozoDashboardChat({ ...card, chatId: "" })).toBeNull();
  expect(dozoDashboardChat({ ...card, chatId: "different" })).toBeNull();
  expect(dozoDashboardChat({ ...card, chatId: card.threadId, groupId: "group" })).toBeNull();
});

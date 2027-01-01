import { expect, it } from "vitest";
import type { WaitingApproval } from "./dozo-waiting-route";
import { waitingApprovalRoute } from "./dozo-waiting-route";

const card: WaitingApproval = {
  spaceId: "s1",
  botId: "b1",
  groupId: null,
  threadId: "t-extra",
  chatId: null,
  runId: "r1",
  botName: "Ada",
  title: "Run a command",
  createdAt: "2026-01-01T00:00:00.000Z",
};

it("opens a card in an extra chat as that chat, never the bot's main chat", () => {
  expect(waitingApprovalRoute({ ...card, chatId: "t-extra" })).toEqual({
    pathname: "/thread",
    params: { botId: "b1", chatId: "t-extra", name: "Ada", spaceId: "s1" },
  });
});

it("opens a card in a group as the group's chat, in its Space", () => {
  expect(waitingApprovalRoute({ ...card, groupId: "g1" })).toEqual({
    pathname: "/group-thread",
    params: { groupId: "g1", threadId: "t-extra", spaceId: "s1" },
  });
});

it("opens a card in the bot's main chat by its thread", () => {
  expect(waitingApprovalRoute(card)).toEqual({
    pathname: "/thread",
    params: { botId: "b1", threadId: "t-extra", name: "Ada", spaceId: "s1" },
  });
});

// @vitest-environment jsdom

import { deferred, flush } from "@rakazo/core/test-async";
import { afterEach, expect, it } from "vitest";
import {
  beginComposerDraftSubmission,
  readComposerDraft,
  readComposerDraftBindings,
  writeComposerDraft,
} from "./composer-draft";
import {
  createSendLine,
  followComposerSend,
  isSendStopped,
  releaseSend,
  sendStopped,
} from "./dozo-send-line";

afterEach(() => localStorage.clear());

it("lets a send go once every send ahead in its chat was accepted, and stops the rest after a failure", async () => {
  const line = createSendLine();
  const one = line.join("bot-1");
  const two = line.join("bot-1");
  const three = line.join("bot-1");
  const elsewhere = line.join("bot-2");
  expect([one.first, two.first, three.first, elsewhere.first]).toEqual([true, false, false, true]);

  let twoReady: boolean | undefined;
  void two.ready.then((go) => {
    twoReady = go;
  });
  await flush();
  expect(twoReady).toBeUndefined();

  one.done(true);
  await expect(two.ready).resolves.toBe(true);
  two.done(false);
  two.done(true); // a second answer changes nothing
  await expect(three.ready).resolves.toBe(false);
  expect(line.holds("bot-1")).toBe(true);
  three.done(false);
  expect(line.holds("bot-1")).toBe(false);

  // A chat whose line emptied after a failure starts afresh.
  expect(line.join("bot-1").first).toBe(true);
  elsewhere.done(true);
  expect(line.holds("bot-2")).toBe(false);
});

it("frees a chat only when no send of it is left, keeping the others' files", () => {
  const sending = new Map([["bot-1", ["a", "b", "c"] as readonly string[]]]);
  releaseSend(sending, "bot-1", ["a"], true);
  expect(sending.get("bot-1")).toEqual(["b", "c"]);
  releaseSend(sending, "bot-1", ["b", "c"], false);
  expect(sending.has("bot-1")).toBe(false);
  releaseSend(sending, "bot-2", [], true);
  expect(sending.get("bot-2")).toEqual([]);
});

it("tells a stopped send from any other failure", () => {
  expect(isSendStopped(sendStopped())).toBe(true);
  expect(isSendStopped(new Error("offline"))).toBe(false);
  expect(isSendStopped("dozo-send-stopped")).toBe(false);
});

/**
 * What the composer does on Enter: the draft becomes the submission and the field clears, while
 * the saved draft keeps the words until the next edit.
 */
function submit(key: string, text: string, sentText = text) {
  beginComposerDraftSubmission(key, text);
  const answer = deferred<boolean>();
  const followed = followComposerSend(key, sentText, answer.promise);
  followed.catch(() => undefined);
  return { answer, followed };
}

it("gives a failed message and every one behind it back to the composer, before what was typed since", async () => {
  const key = "bot:bot-1:thread-1";
  const one = submit(key, "first words");
  const two = submit(key, "second words", "/summarize\nsecond words");
  const three = submit(key, "third words");
  writeComposerDraft(key, "typed @Scout since", undefined, [
    { start: 6, end: 12, mention: { kind: "bot", id: "bot-2", name: "Scout" } },
  ]);

  one.answer.resolve(false);
  await expect(one.followed).resolves.toBe(false);
  two.answer.reject(sendStopped());
  three.answer.reject(sendStopped());
  await expect(two.followed).rejects.toSatisfy(isSendStopped);
  await expect(three.followed).rejects.toSatisfy(isSendStopped);

  const restored = "first words\n/summarize\nsecond words\nthird words\ntyped @Scout since";
  expect(readComposerDraft(key)).toBe(restored);
  const [binding] = readComposerDraftBindings(key);
  expect(restored.slice(binding!.start, binding!.end)).toBe("@Scout");
});

it("gives each message back once when nothing was typed after the last one", async () => {
  const key = "bot:bot-1:thread-1";
  const one = submit(key, "will fail");
  const two = submit(key, "waits behind");
  one.answer.resolve(false);
  two.answer.reject(sendStopped());
  await two.followed.catch(() => undefined);
  expect(readComposerDraft(key)).toBe("will fail\nwaits behind");
});

it("keeps a message's mentions and skill picks where they were in its words", async () => {
  const key = "group:group-1";
  const mention = { kind: "bot" as const, id: "bot-2", name: "Scout" };
  beginComposerDraftSubmission(key, "ask @Scout");
  writeComposerDraft(key, "ask @Scout", undefined, [{ start: 4, end: 10, mention }]);
  const first = deferred<boolean>();
  const one = followComposerSend(key, "/plan\nask @Scout", first.promise);
  const two = submit(key, "next");

  first.reject(new Error("offline"));
  await expect(one).rejects.toThrow("offline");
  two.answer.reject(sendStopped());
  await two.followed.catch(() => undefined);

  const restored = readComposerDraft(key);
  expect(restored).toBe("/plan\nask @Scout\nnext");
  const [binding] = readComposerDraftBindings(key);
  expect(restored.slice(binding!.start, binding!.end)).toBe("@Scout");
});

it("keeps skill picks of a message that had no words of its own", async () => {
  const key = "bot:bot-1";
  const one = submit(key, "", "/plan\n/review");
  const two = submit(key, "after");
  one.answer.resolve(false);
  two.answer.reject(sendStopped());
  await two.followed.catch(() => undefined);
  expect(readComposerDraft(key)).toBe("/plan\n/review\nafter");
});

it("leaves a send that fails alone, or one that was accepted, to the composer", async () => {
  const key = "bot:bot-1";
  const alone = submit(key, "alone");
  writeComposerDraft(key, "typed since");
  alone.answer.resolve(false);
  await alone.followed;
  expect(readComposerDraft(key)).toBe("typed since");

  writeComposerDraft(key, "");
  const one = submit(key, "one");
  const two = submit(key, "two");
  one.answer.resolve(true);
  await expect(one.followed).resolves.toBe(true);
  // Now alone in the line, its failure is the composer's to show, as for any single send.
  two.answer.resolve(false);
  await two.followed;
  // Left as the composer saved it: its own words, which the composer puts back itself.
  expect(readComposerDraft(key)).toBe("two");
});

it("does not follow a composer without a draft of its own", async () => {
  const answer = Promise.resolve(false);
  expect(followComposerSend("", "words", answer)).toBe(answer);
});

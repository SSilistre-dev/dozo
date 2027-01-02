import { beforeEach, expect, it, vi } from "vitest";
import { files } from "./composer/composer-disk.test-support";
import {
  composerDraftScope,
  readComposerDraft,
  writeComposerDraft,
} from "./composer/composer-draft";
import { dozoJoinDrafts } from "./dozo-draft-join";

vi.mock("./api/api", () => ({ currentApiBase: () => "https://api.example.test" }));

// A bot's chat before and after its thread is known.
const unknown = composerDraftScope("user-a", "bot-1", undefined)!;
const known = composerDraftScope("user-a", "bot-1", undefined, "thread-1")!;
const mention = (name: string, start: number) => ({
  start,
  end: start + name.length + 1,
  mention: { kind: "bot" as const, id: `id-${name}`, name },
});
const typedFile = () => [...files.keys()].find((path) => path.endsWith("/bot%3Abot-1.json"));

beforeEach(() => {
  files.clear();
});

it("keeps the older draft and what was typed before the chat was known", () => {
  writeComposerDraft(known, "Older draft", []);
  writeComposerDraft(unknown, "typed offline", []);
  expect(readComposerDraft(known).text).toBe("Older draft\ntyped offline");
  // One draft from here on: nothing is left to join again, and clearing it clears both.
  expect(typedFile()).toBeUndefined();
  expect(readComposerDraft(known).text).toBe("Older draft\ntyped offline");
  writeComposerDraft(known, "", []);
  expect(readComposerDraft(known).text).toBe("");
});

it("opens the older draft as it was when nothing was typed", () => {
  writeComposerDraft(known, "Older draft", []);
  expect(readComposerDraft(known).text).toBe("Older draft");
});

it("joins once when the typed copy outlived the first time", () => {
  // What a start finds after the joined draft was saved and the delete of the typed copy failed.
  writeComposerDraft(known, "Older draft\ntyped offline", []);
  writeComposerDraft(unknown, "typed offline", []);
  expect(readComposerDraft(known).text).toBe("Older draft\ntyped offline");
  expect(typedFile()).toBeUndefined();
});

it("leaves the typed text to the bot's own chat when an extra chat opens", () => {
  const extra = composerDraftScope("user-a", "bot-1", undefined, "extra-1", "extra-1")!;
  writeComposerDraft(extra, "Extra draft", []);
  writeComposerDraft(unknown, "typed offline", []);
  expect(readComposerDraft(extra).text).toBe("Extra draft");
  expect(readComposerDraft(known).text).toBe("typed offline");
});

it("marks only a bot's own chat as unknown, and only until its thread is", () => {
  expect(unknown.unknownChat).toBe(true);
  for (const scope of [
    known,
    composerDraftScope("user-a", undefined, "group-1"),
    composerDraftScope("user-a", "bot-1", undefined, undefined, "extra-1"),
  ])
    expect(scope?.unknownChat).toBeUndefined();
});

it("moves the typed text's mentions along with it", () => {
  const older = { text: "Ask @Ada", bindings: [mention("Ada", 4)] };
  const joined = dozoJoinDrafts(older, { text: "and @Bo too", bindings: [mention("Bo", 4)] });
  expect(
    joined.bindings.map(({ start, end, mention }) => [mention.id, joined.text.slice(start, end)]),
  ).toEqual([
    ["id-Ada", "@Ada"],
    ["id-Bo", "@Bo"],
  ]);
});

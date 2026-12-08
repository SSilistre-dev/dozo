import assert from "node:assert/strict";
import { test } from "node:test";
import { brandVerdict, commitReasons, decide, forkOwned, parseRaw } from "./check.mjs";

const BRAND = "dozo/brand/brand.json";
const rule = (over = {}) => ({
  file: "apps/web/src/components/call/IncomingCall.tsx",
  find: "    try {\n      const answered = await respond(call);",
  replace: "    try {\n      if (isLeaving()) return;\n      const answered = await respond(call);",
  requires: ["apps/web/src/lib/dozo-call-gate.ts"],
  reason: "call check: no answer for a page that reloads",
  ...over,
});
const brand = (anchored, over = {}) => JSON.stringify({ from: "Rakazo", to: "Dozo", anchored, ...over });
const changed = (path, modes = ["100644", "100644"]) => ({ path, modes });
const reader = (before, after) => (side) => (side === "merge" ? before : after);

test("only the fork's own files may change at all", () => {
  for (const p of [
    "dozo/brand/brand.json",
    "apps/web/src/dozo-x.ts",
    "packages/a/src/dozo-dir/f.ts",
    "packages/db/prisma/migrations/20270116000006_dozo_bot_chats_member_owner/migration.sql",
  ])
    assert.equal(forkOwned(p), true, p);
  for (const p of [
    ".github/workflows/dozo-sync.yml",
    "Makefile",
    "apps/web/src/app.ts",
    "dozo/.stage/src/app.ts",
    "README.md",
    "packages/db/prisma/migrations/20270116000000_private_per_member_bot_chats/migration.sql",
    "packages/db/prisma/migrations/20270116000006_dozo_x/other.sql",
    "packages/db/prisma/migrations/dozo_x/migration.sql",
  ])
    assert.equal(forkOwned(p), false, p);
});

test("an upstream file, a workflow or a symlink is never published", () => {
  assert.equal(decide([changed("apps/api/src/app.ts")], reader()).verdict, "refuse");
  assert.equal(decide([changed(".github/workflows/dozo-gate.yml"), changed(BRAND)], reader()).verdict, "refuse");
  assert.equal(decide([changed("dozo/x", ["000000", "120000"])], reader()).verdict, "refuse");
});

test("a new fork migration is published and listed; one that was there before is refused", () => {
  const m = "packages/db/prisma/migrations/20270116000006_dozo_bot_chats_member_owner/migration.sql";
  assert.deepEqual(decide([changed(m, ["000000", "100644"])], reader()), { verdict: "publish", reasons: [m] });
  assert.equal(decide([changed(m)], reader()).verdict, "refuse");
  assert.equal(decide([changed(m, ["100644", "000000"])], reader()).verdict, "refuse");
});

test("ledgers, tests and fork code are published, each in the list", () => {
  for (const p of [
    "dozo/db/thread-bot-reviewed.tsv",
    "dozo/db/module-state-reviewed.tsv",
    "dozo/brand/upstream-tests-known.tsv",
    "packages/testkit/src/dozo-isolation-exemptions.ts",
    "dozo/e2e/surfaces/signed-out.ts",
    "dozo/docker/gate.sh",
    "dozo/brand/brand.config.test.mjs",
  ])
    assert.deepEqual(decide([changed(p)], reader()), { verdict: "publish", reasons: [p] }, p);
});

test("no change after the merge, or a pure re-anchor, lists nothing", () => {
  assert.deepEqual(decide([], reader()), { verdict: "publish", reasons: [] });
  const moved = rule({
    find: "    try {\n      const answered = await respondToIncoming(call, () =>",
    replace: "    try {\n      if (isLeaving()) return;\n      const answered = await respondToIncoming(call, () =>",
  });
  const d = decide([changed(BRAND)], reader(brand([rule(), rule({ file: "b.ts" })]), brand([moved, rule({ file: "b.ts" })])));
  assert.deepEqual(d, { verdict: "publish", reasons: [] });
});

test("a re-anchor that changes the lines the rule puts in is listed", () => {
  const more = rule({ replace: "    try {\n      if (isLeaving()) return;\n      log();\n      const answered = await respond(call);" });
  assert.match(brandVerdict(brand([rule()]), brand([more]))[0], /changes what it does/);
});

test("a security rule, even only re-anchored, is listed", () => {
  const sec = rule({ reason: "who may edit a bot: only its owner" });
  const moved = { ...sec, find: `${sec.find}\n`, replace: `${sec.replace}\n` };
  assert.match(brandVerdict(brand([sec]), brand([moved])).join("\n"), /security rule re-anchored/);
  const billing = rule({ file: "apps/api/src/billing.ts" });
  assert.match(brandVerdict(brand([billing]), brand([{ ...billing, find: `x${billing.find}`, replace: `x${billing.replace}` }])).join(), /security/);
});

test("a dropped or added rule, or a change outside the anchored rules, is listed", () => {
  assert.match(brandVerdict(brand([rule()]), brand([]))[0], /rule dropped/);
  assert.match(brandVerdict(brand([]), brand([rule()]))[0], /rule added/);
  assert.match(brandVerdict(brand([], { leak: [] }), brand([], { leak: ["x"] }))[0], /"leak" changed/);
  assert.match(brandVerdict("{", brand([]))[0], /does not parse/);
  assert.deepEqual(decide([changed(BRAND, ["100644", "000000"])], reader()), { verdict: "publish", reasons: [`${BRAND} added or deleted`] });
  // Brand rules are listed next to the other files, not only when brand.json changed alone.
  const both = decide([changed("dozo/x.ts"), changed(BRAND)], reader(brand([rule()]), brand([])));
  assert.deepEqual(both.reasons, ["dozo/x.ts", `rule dropped: ${rule().file}: ${rule().reason}`]);
});

test("reordering rules is no change", () => {
  const a = rule({ file: "a.ts" });
  const b = rule({ file: "b.ts" });
  assert.deepEqual(brandVerdict(brand([a, b]), brand([b, a])), []);
});

test("the inserted lines must keep their order", () => {
  const two = rule({ replace: "    try {\n      a();\n      b();\n      const answered = await respond(call);" });
  const swapped = { ...two, replace: "    try {\n      b();\n      a();\n      const answered = await respond(call);" };
  assert.match(brandVerdict(brand([two]), brand([swapped]))[0], /changes what it does/);
});

test("git's raw diff is read path by path, with modes", () => {
  const raw =
    ":100644 100644 aaa bbb M\0dozo/brand/brand.json\0" +
    ":000000 160000 000 ccc A\0dozo/sub\0" +
    ":100644 000000 ddd 000 D\0a b/c\nd.ts\0";
  assert.deepEqual(parseRaw(raw), [
    { path: BRAND, modes: ["100644", "100644"] },
    { path: "dozo/sub", modes: ["000000", "160000"] },
    { path: "a b/c\nd.ts", modes: ["100644", "000000"] },
  ]);
  assert.deepEqual(parseRaw(""), []);
});

test("every agent commit is checked, not only the end result", () => {
  const ok = { sha: "1", parents: 1, changes: [changed(BRAND)] };
  assert.deepEqual(commitReasons([ok]), []);
  const added = { sha: "2", parents: 1, changes: [changed(".github/workflows/x.yml", ["000000", "100644"])] };
  const removed = { sha: "3", parents: 1, changes: [changed(".github/workflows/x.yml", ["100644", "000000"])] };
  assert.equal(commitReasons([ok, added, removed]).length, 2);
  assert.match(commitReasons([{ sha: "4", parents: 2, changes: [] }])[0], /merge commit/);
});

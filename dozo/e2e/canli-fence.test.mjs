// Offline test of canli/fence.ts (`make olc`): the live run's fence must classify every procedure
// of the namespaces it guards, read from the contracts themselves, so a procedure added there fails
// here until it is classified. Unknown procedures are refused at run time.
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  BOOT_PROBE,
  FENCED_NAMESPACES,
  fenceVerdict,
  isNetworkFlap,
  READS,
  WRITES,
} from "./canli/fence.ts";

const SRC = new URL("../../packages/contracts/src/", import.meta.url);
const files = readdirSync(SRC)
  .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
  .map((name) => readFileSync(new URL(name, SRC), "utf8"));

/** The lines of the object literal that opens at `start` (a line ending in `{`), without it. */
function block(lines, start) {
  const indent = lines[start].match(/^ */)[0].length;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (new RegExp(`^ {${indent}}[}\\]]`).test(lines[i])) return out;
    out.push(lines[i]);
  }
  throw new Error(`unclosed block at line ${start}`);
}

/** Every procedure of an object literal, as `prefix/key[/key]`: `oc` values, nested literals and named contracts. */
function procedures(lines, prefix) {
  const indent = Math.min(
    ...lines.filter((l) => /^\s+\w+:/.test(l)).map((l) => l.match(/^ */)[0].length),
  );
  const found = [];
  lines.forEach((line, i) => {
    const key = line.match(new RegExp(`^ {${indent}}(\\w+):\\s*(.*)$`));
    if (!key) return;
    const [, name, value] = key;
    const path = `${prefix}/${name}`;
    if (/^oc\b/.test(value)) found.push(path);
    else if (value === "{") found.push(...procedures(block(lines, i), path));
    else if (/^\w+Contract,?$/.test(value)) found.push(...named(value.replace(/,$/, ""), path));
    else throw new Error(`cannot read ${path}: ${value}`);
  });
  return found;
}

/** The procedures of `export const <id> = {` (or its pure-marked call form, or `const <id>Value`, the literal behind a contract typed by its interface) in any contract file. */
function named(id, prefix) {
  for (const text of files) {
    const lines = text.split("\n");
    const start = lines.findIndex((line) =>
      new RegExp(
        `^(?:export const ${id}|const ${id}Value) = (?:/\\* @__PURE__ \\*/ \\(\\(\\) => \\()?\\{$`,
      ).test(line),
    );
    if (start !== -1) return procedures(block(lines, start), prefix);
  }
  throw new Error(`${id} not found in packages/contracts/src`);
}

/** A namespace written inline in one of upstream's topic contracts (`  accessGrants: {`). */
function inline(namespace) {
  const texts = readdirSync(SRC, { recursive: true })
    .filter((name) => name.endsWith("-rpc.ts"))
    .map((name) => readFileSync(new URL(name, SRC), "utf8").split("\n"));
  const found = texts.filter((lines) => lines.includes(`  ${namespace}: {`));
  assert.equal(found.length, 1, `${namespace} is not in exactly one *-rpc.ts`);
  return procedures(block(found[0], found[0].indexOf(`  ${namespace}: {`)), namespace);
}

// How each fenced namespace reaches the router: the fork's own contracts by name (mounted by brand
// rules in rpc/app-contract.ts), upstream's inline in its topic contract.
const contract = {
  dozoAdmin: () => named("dozoAdminContract", "dozoAdmin"),
  dozoSiteSettings: () => named("dozoSiteSettingsContract", "dozoSiteSettings"),
  accessGrants: () => inline("accessGrants"),
  marketplace: () => inline("marketplace"),
  dashboard: () => inline("dashboard"),
  computer: () => inline("computer"),
  models: () => inline("models"),
};

test("every procedure of the fenced namespaces is classified, and nothing else is", () => {
  assert.deepEqual(Object.keys(contract).sort(), [...FENCED_NAMESPACES].sort());
  const all = Object.values(contract).flatMap((read) => read());
  assert.ok(all.length > 20, `only ${all.length} procedures read from the contracts`);
  const unclassified = all.filter((p) => !READS.has(p) && !WRITES.has(p) && p !== BOOT_PROBE);
  assert.deepEqual(unclassified, [], "classify these in dozo/e2e/canli/fence.ts");
  const classified = [...READS, ...WRITES, BOOT_PROBE];
  assert.equal(
    new Set(classified).size,
    classified.length,
    "each procedure needs exactly one classification",
  );
  const stale = classified.filter((p) => !all.includes(p));
  assert.deepEqual(stale, [], "listed in fence.ts but gone from the contracts");
  for (const path of READS) assert.equal(fenceVerdict(`/rpc/${path}`).pass, true, path);
  for (const path of WRITES) assert.equal(fenceVerdict(`/rpc/${path}`).pass, false, path);
});

test("the live probe can read a card or a reply, but cannot cancel a run, erase a home or bill a model probe", () => {
  assert.equal(BOOT_PROBE, "computer/boot");
  assert.ok(inline("threads").includes("threads/replies"));
  assert.equal(fenceVerdict("//rpc/computer/erase").pass, false);
  for (const path of [
    "dashboard/list",
    "threads/replies",
    "computer/status",
    "computer/boot",
    "models/list",
  ])
    assert.equal(fenceVerdict(`/rpc/${path}`).pass, true, path);
  for (const path of [
    "dashboard/dismiss",
    "dashboard/newAction",
    "computer/erase",
    "computer/erase/",
    "computer/%65rase",
    "%63omputer/erase",
    "computer%2Ferase",
    "computer//erase",
    "computer/reset",
    "computer/recover",
    "computer/restart",
    "computer/restoreHomeVersion",
    "computer/update",
    "computer/newAction",
    "models/newAction",
    "models/testCompatibleModel",
  ])
    assert.equal(fenceVerdict(`/rpc/${path}`).pass, false, path);
});

// Playwright's APIRequestContext bypasses page.route. Keep direct POST targets literal and
// check them here too, before any scenario runs with a live session.
test("direct requests in the live scenarios respect the same fence", () => {
  const dir = new URL("./canli/", import.meta.url);
  const writes = /\brequest\.(?:post|put|patch|delete|fetch)\s*\(\s*([^,)]+)/g;
  for (const file of readdirSync(dir, { recursive: true }).filter((name) => name.endsWith(".ts"))) {
    const source = readFileSync(new URL(file, dir), "utf8");
    for (const [, argument] of source.matchAll(writes)) {
      const literal = argument.trim().match(/^["'](\/[^"']+)["']$/);
      assert.ok(literal, `${file}: use a literal path or a request through the page`);
      const path = new URL(literal[1], "https://example.test").pathname;
      assert.ok(fenceVerdict(path).pass, `${file}: ${path} is fenced`);
    }
  }
});

test("the reads the admin pages make pass; writes and unknown procedures are refused", () => {
  for (const read of [
    "dozoAdmin/bans",
    "dozoAdmin/users",
    "dozoAdmin/billing/summary",
    "accessGrants/list",
  ])
    assert.equal(fenceVerdict(`/rpc/${read}`).pass, true, read);
  for (const write of [
    "dozoAdmin/ban",
    "dozoAdmin/unban",
    "dozoAdmin/setPlan",
    "dozoAdmin/plans/setQuota",
    "billing/portal",
    "updater/apply",
    "bots/reviewTemplateShare",
    "bots/unlinkEmailAddress",
  ])
    assert.equal(fenceVerdict(`/rpc/${write}`).pass, false, write);
  const unknown = fenceVerdict("/rpc/dozoAdmin/somethingNew");
  assert.equal(unknown.pass, false);
  assert.match(
    unknown.reason,
    /unknown procedure dozoAdmin\/somethingNew: if it only reads, add it to READS/,
  );
  // Outside the fence the probe's own account works as any member's.
  assert.equal(fenceVerdict("/rpc/billing/checkout").pass, true);
  assert.equal(fenceVerdict("/rpc/threads/send").pass, true);
  assert.equal(fenceVerdict("/api/auth/sign-in/email").pass, true);
});

test("isNetworkFlap: only the machine's own network changes", () => {
  assert.equal(isNetworkFlap("page.goto: net::ERR_NETWORK_CHANGED at https://x/"), true);
  assert.equal(isNetworkFlap("net::ERR_INTERNET_DISCONNECTED"), true);
  assert.equal(isNetworkFlap("net::ERR_CONNECTION_REFUSED"), false);
  assert.equal(isNetworkFlap("Timeout 45000ms exceeded"), false);
});

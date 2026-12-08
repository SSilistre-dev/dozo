#!/usr/bin/env node
// What the publish job of .github/workflows/dozo-sync.yml may do with a sync branch: the commit
// dozo/sync.sh made (main merged with upstream) plus whatever the sync agent committed on top.
// It never trusts the agent or the job that ran it: run it from a checkout of main, not the branch.
//
//   node dozo/sync-agent/check.mjs <main> <upstream> <merge> <tip>
//
// <main> and <upstream> are the tips fetched from origin and from upstream by the publish job;
// <merge> is sync.sh's merge commit and <tip> the branch to publish (equal when no agent ran).
// Exit 0: publish, with auto-merge; each "changed:" line names a change beyond a pure re-anchor of
// the brand rules, for the pull request's list. Exit 2: refuse, publish nothing ("refuse:" lines).
// Exit 64: usage. The last line is "verdict: publish|refuse (...)".
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BRAND = "dozo/brand/brand.json";

// Words of a rule that may carry sign-in, authorization, approvals, send limits, billing, tenant
// isolation, the sandbox or a secret. Deliberately broad: a false hit only adds a line to the list.
const SECURITY =
  /auth|sign.?in|sign.?up|log.?in|log.?out|session|password|passkey|token|secret|credential|cookie|oauth|permission|\brole|admin|owner|approv|consent|limit|quota|billing|\bbill|\bplans?\b|price|pricing|stripe|payment|checkout|subscri|tenant|isolat|sandbox|computer|exec|spawn|shell|\bhost|csrf|cors|crypt|vault|invite|member|guard|policy|seal|trust|verif|access|privat|security|allow|deny|block|refus|forbid|\bkey\b|api.?key|process\.env|rate|throttl|redirect|origin|jwt|hmac|signature|signed|webhook|sanitiz|escap|xss|rbac|\bacl|scope|bearer|header|url|csp|nonce|hash/i;

// A fork migration, named like the fork's others: what dozo/SYNC.md ("Threads owner guard") asks
// for when upstream changes the threads owner check. Only a new one may be published (decide).
const FORK_MIGRATION = /^packages\/db\/prisma\/migrations\/\d{14}_dozo_[a-z0-9_]+\/migration\.sql$/;

// A path the agent may change at all: the fork's own files. Upstream files, workflows, the Makefile
// and build output never.
export function forkOwned(path) {
  if (path.startsWith("dozo/.stage/")) return false;
  if (path.startsWith("dozo/") || FORK_MIGRATION.test(path)) return true;
  return /^(apps|packages)\//.test(path) && path.split("/").some((part) => part.startsWith("dozo-"));
}

const lines = (text) => text.split("\n");
const minus = (a, b) => {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
};
// What a rule does to the file, without the context around it: the lines it takes out and puts in,
// in order. Where they sit among the context is not compared: a rule whose place matters for
// safety is a security rule above.
const edit = (rule) =>
  JSON.stringify([minus(lines(rule.find), lines(rule.replace)), minus(lines(rule.replace), lines(rule.find))]);
const ruleKey = (rule) => JSON.stringify([rule.file, rule.reason, rule.requires ?? []]);
const label = (rule) => `${rule.file}: ${rule.reason}`;
const touchesSecurity = (rule) =>
  SECURITY.test([rule.file, rule.reason, rule.find, rule.replace, ...(rule.requires ?? [])].join("\n"));

// What a brand.json change did beyond a pure re-anchor (a rule that keeps its file, reason,
// requirements and the very lines it takes out and puts in, only the context it is found by moved,
// and does not read like a security rule): one line each, for the pull request's list.
export function brandVerdict(oldText, newText) {
  let before, after;
  try {
    before = JSON.parse(oldText);
    after = JSON.parse(newText);
  } catch {
    return [`${BRAND} does not parse`];
  }
  const reasons = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k !== "anchored" && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      reasons.push(`${BRAND}: "${k}" changed`);
  }
  const was = (before.anchored ?? []).map((r) => JSON.stringify(r));
  const now = (after.anchored ?? []).map((r) => JSON.stringify(r));
  const groups = new Map();
  const put = (side, list) => {
    for (const s of list) {
      const rule = JSON.parse(s);
      const g = groups.get(ruleKey(rule)) ?? { gone: [], came: [] };
      g[side].push(rule);
      groups.set(ruleKey(rule), g);
    }
  };
  put("gone", minus(was, now));
  put("came", minus(now, was));
  for (const { gone, came } of groups.values()) {
    const any = gone[0] ?? came[0];
    if (gone.length !== came.length) {
      reasons.push(`rule ${gone.length > came.length ? "dropped" : "added"}: ${label(any)}`);
      continue;
    }
    if (JSON.stringify(gone.map(edit).sort()) !== JSON.stringify(came.map(edit).sort()))
      reasons.push(`rule changes what it does, not only its anchor: ${label(any)}`);
    if ([...gone, ...came].some(touchesSecurity)) reasons.push(`security rule re-anchored: ${label(any)}`);
  }
  return reasons;
}

// changes: [{ path, modes: [old, new] }] from `git diff --raw`. readBrand(side) returns brand.json
// at "merge" or "tip". Returns { verdict: "publish" | "refuse", reasons }: for publish, what changed
// beyond a pure re-anchor of the brand rules (empty when nothing did).
// `git diff --raw -z --no-abbrev` output: [{ path, modes: [old, new] }].
export function parseRaw(raw) {
  const parts = raw.split("\0").filter(Boolean);
  const changes = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [oldMode, newMode] = parts[i].slice(1).split(" ");
    changes.push({ path: parts[i + 1], modes: [oldMode, newMode] });
  }
  return changes;
}

const unpublishable = (changes) =>
  changes.flatMap(({ path, modes }) =>
    !forkOwned(path)
      ? [`not a fork file: ${path}`]
      : modes.some((m) => m === "120000" || m === "160000")
        ? [`symlink or submodule: ${path}`]
        : [],
  );

// Every commit the agent added, not only the end result: a file added and removed again still
// lands in main's history. commits: [{ sha, parents, changes }], parents a count.
export function commitReasons(commits) {
  return commits.flatMap(({ sha, parents, changes }) =>
    parents !== 1 ? [`${sha} is a merge commit`] : unpublishable(changes).map((r) => `${sha}: ${r}`),
  );
}

export function decide(changes, readBrand) {
  // Against the merge, not per commit: a migration that was there before may have run in production.
  const refuse = [
    ...unpublishable(changes),
    ...changes
      .filter(({ path, modes }) => FORK_MIGRATION.test(path) && modes[0] !== "000000")
      .map(({ path }) => `changes a migration that may already have run: ${path}`),
  ];
  if (refuse.length) return { verdict: "refuse", reasons: refuse };
  const changed = changes.filter((c) => c.path !== BRAND).map((c) => c.path);
  const brand = changes.find((c) => c.path === BRAND);
  if (brand) {
    const [a, b] = brand.modes;
    if (a === "000000" || b === "000000") changed.push(`${BRAND} added or deleted`);
    else changed.push(...brandVerdict(readBrand("merge"), readBrand("tip")));
  }
  return { verdict: "publish", reasons: changed };
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const diff = (a, b) =>
  parseRaw(
    execFileSync("git", ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", a, b], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    }),
  );
const isAncestor = (a, b) => {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch {
    return false;
  }
};

// The merge commit must be exactly what sync.sh makes: main (or an older main) merged with
// upstream (or an older upstream), cleanly, with nothing added in the merge itself.
function checkMerge(main, upstream, merge) {
  const parents = git("rev-list", "--parents", "-n", "1", merge).split(" ").slice(1);
  if (parents.length !== 2) return [`${merge} is not a merge of two commits`];
  const [ours, theirs] = parents;
  const reasons = [];
  if (!isAncestor(ours, main)) reasons.push("the merge's first parent is not on main");
  if (!isAncestor(theirs, upstream)) reasons.push("the merge's second parent is not on upstream");
  let tree = "";
  try {
    tree = git("merge-tree", "--write-tree", ours, theirs).split("\n")[0];
  } catch {
    reasons.push("main and upstream do not merge cleanly");
  }
  if (tree && tree !== git("rev-parse", `${merge}^{tree}`)) reasons.push("the merge commit's tree is not the clean merge");
  return reasons;
}

function main(argv) {
  if (argv.length !== 4) {
    console.log("usage: node dozo/sync-agent/check.mjs <main> <upstream> <merge> <tip>");
    return 64;
  }
  const [mainRef, upstream, merge, tip] = argv.map((r) => git("rev-parse", "--verify", `${r}^{commit}`));
  const bad = checkMerge(mainRef, upstream, merge);
  if (!isAncestor(merge, tip)) bad.push("the branch does not build on the merge commit");
  else {
    const commits = git("rev-list", "--reverse", "--parents", `${merge}..${tip}`)
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha, ...parents] = line.split(" ");
        return { sha, parents: parents.length, changes: parents.length === 1 ? diff(parents[0], sha) : [] };
      });
    bad.push(...commitReasons(commits));
  }
  if (bad.length) {
    for (const r of bad) console.log(`refuse: ${r}`);
    return 2;
  }
  const changes = diff(merge, tip);
  const { verdict, reasons } = decide(changes, (side) => git("show", `${side === "merge" ? merge : tip}:${BRAND}`));
  for (const r of reasons) console.log(`${verdict === "refuse" ? "refuse" : "changed"}: ${r}`);
  console.log(`verdict: ${verdict} (${changes.length} file(s) changed after the merge)`);
  return verdict === "refuse" ? 2 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

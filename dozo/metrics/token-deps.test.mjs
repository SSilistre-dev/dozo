// Run the container's dependency step without Docker, a registry, or a real installation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const script = fileURLToPath(new URL("./token-deps.sh", import.meta.url));
const upstream = "importers:\n  apps/mobile:\n  apps/web:\n";
const mobile = "    dependencies:\n      a:\n        specifier: 1.0.0\n        version: 1.0.0\n";
const first = upstream.replace("  apps/web:", `${mobile}  apps/web:`);
const staged = first + mobile.replace("a:", "b:");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "token-deps-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "çalışma alanı");
  const unit = path.join(dir, "unit");
  const cache = path.join(dir, "cache");
  const lock = path.join(dir, "stage.yaml");
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const list = (name, importer, dep, before, after) => {
    const json = JSON.stringify({ importer, add: [`${dep}@1.0.0`], integrity: {} });
    put(path.join(work, "dozo/deps", `${name}.json`), json);
    put(path.join(work, importer, "package.json"), "{}");
    const key = sha(`${before}\0{}\0${json}`);
    put(path.join(cache, "locks", `${key}.yaml`), after);
  };
  put(path.join(work, "pnpm-lock.yaml"), upstream);
  list("mobile", "apps/mobile", "a", upstream, first);
  list("web-app", "apps/web", "b", first, staged);
  fs.copyFileSync(
    new URL("../deps/apply.mjs", import.meta.url),
    path.join(work, "dozo/deps/apply.mjs"),
  );
  put(lock, staged);
  put(path.join(unit, "node_modules/.dozo-deps"), `${sha(staged)}\n`);
  // The unit gate can add a coverage provider in its copy after recording the staged hash.
  put(path.join(unit, "pnpm-lock.yaml"), "coverage provider added here");
  put(path.join(unit, "packages/db/src/generated/schema.js"), "generated");
  fs.mkdirSync(path.join(work, "packages/db/src"), { recursive: true });
  const modules = "packages/testkit/node_modules/@rakazo";
  fs.mkdirSync(path.join(unit, modules), { recursive: true });
  fs.symlinkSync("../../../adapters", path.join(unit, modules, "adapters"));
  put(path.join(unit, "packages/adapters/index.js"), 'module.exports = "stale";');
  put(path.join(work, "packages/adapters/index.js"), 'module.exports = "güncel";');
  put(path.join(work, "packages/testkit/probe.cjs"), 'console.log(require("@rakazo/adapters"));');
  // A regression must never contact the registry, including when run with networking enabled.
  const corepack = path.join(dir, "bin/corepack");
  put(corepack, "#!/bin/sh\n: > corepack.called\nexit 1\n");
  fs.chmodSync(corepack, 0o755);
  const run = () =>
    spawnSync("sh", [script, unit, lock, cache], {
      cwd: work,
      encoding: "utf8",
      env: { ...process.env, PATH: `${path.dirname(corepack)}:${process.env.PATH}` },
    });
  return { work, unit, lock, run };
}

test("replays both lists in order and imports the working copy through pnpm links", (t) => {
  const { work, run } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(work, "pnpm-lock.yaml"), "utf8"), staged);
  const probe = spawnSync(process.execPath, ["packages/testkit/probe.cjs"], {
    cwd: work,
    encoding: "utf8",
  });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stdout.trim(), "güncel");
});

test("rejects an old unit marker even when the staged lock is current", (t) => {
  const { unit, run } = fixture(t);
  fs.writeFileSync(path.join(unit, "node_modules/.dozo-deps"), sha(upstream));
  const result = run();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /another lockfile/);
});

test("rejects a stale stage even when unit matches the replayed lock", (t) => {
  const { lock, run } = fixture(t);
  fs.writeFileSync(lock, first);
  const result = run();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /staged lockfile/);
});

test("a new importer manifest invalidates matching old stage and unit hashes offline", (t) => {
  const { work, run } = fixture(t);
  fs.writeFileSync(path.join(work, "apps/web/package.json"), '{"name":"changed"}');
  const result = run();
  assert.equal(result.status, 2);
  assert.equal(fs.existsSync(path.join(work, "corepack.called")), false);
  assert.match(result.stderr, /no cached result for web-app.json/);
  assert.equal(fs.existsSync(path.join(work, "node_modules")), false);
});

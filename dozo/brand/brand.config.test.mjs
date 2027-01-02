import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  apply,
  bare,
  bareRun,
  check,
  configFile,
  read,
  shipped,
  tempDir,
  tree,
  withoutFiles,
} from "./brand.test-support.mjs";
import { buildScanner, inScope, loadConfig, rewrite } from "./lib.mjs";

// The config, the command line and the shipped brand.json.

describe("config validation", () => {
  const rejects = (raw, pattern) => {
    const file = path.join(tempDir(), "brand.json");
    fs.writeFileSync(file, typeof raw === "string" ? raw : JSON.stringify(raw));
    const res = check(tree({ "src/a.ts": "x" }), file);
    assert.equal(res.status, 2, `${JSON.stringify(raw)}: ${res.stderr}`);
    assert.match(res.stderr, pattern);
    assert.doesNotMatch(res.stderr, /\n\s+at /, "a message, not a stack trace");
  };
  const base = { from: "Rakazo", to: "Dozo", include: ["src/**"] };

  it("rejects unreadable or malformed JSON, a missing from or to, and an empty include", () => {
    rejects("{not json", /cannot read config/);
    rejects("[]", /must be a JSON object/);
    rejects("null", /must be a JSON object/);
    rejects({ ...base, from: undefined }, /needs `from` and `to`/);
    rejects({ ...base, to: undefined }, /needs `from` and `to`/);
    rejects({ ...base, to: 5 }, /needs `from` and `to`/);
    rejects({ ...base, include: [] }, /`include` is empty/);
    rejects({ from: "Rakazo", to: "Dozo" }, /`include` is empty/);
  });

  it("rejects unknown keys, so a typo or a removed option never disables a check silently", () => {
    rejects({ ...base, keeps: [] }, /unknown key keeps/);
    rejects({ ...base, allow: { lowercase: [] } }, /unknown key allow\.lowercase/);
    rejects({ ...base, allow: { files: [] } }, /unknown key allow\.files/);
    rejects({ ...base, allow: [] }, /`allow` must be an object/);
  });

  const lists = {
    exclude: (x) => ({ exclude: x }),
    keep: (x) => ({ keep: x }),
    "allow.phrases": (x) => ({ allow: { phrases: x } }),
    "allow.text": (x) => ({ allow: { text: x } }),
    "allow.paths": (x) => ({ allow: { paths: x } }),
    "allow.binary": (x) => ({ allow: { binary: x } }),
    literals: (x) => ({ literals: x }),
  };
  const good = {
    exclude: { glob: "x/**", reason: "r" },
    keep: { text: "a", files: ["x"], reason: "r" },
    "allow.phrases": { text: "a", files: ["x"], reason: "r" },
    "allow.text": { file: "x", text: "a", reason: "r" },
    "allow.paths": { glob: "x", reason: "r" },
    "allow.binary": { glob: "x", reason: "r" },
    literals: { find: "a", replace: "b", reason: "r" },
  };
  for (const [name, wrap] of Object.entries(lists)) {
    it(`${name}: a reason is required on every entry, not only the first, and every field`, () => {
      const pattern = new RegExp(`every ${name.replace(".", "\\.")} entry needs a reason`);
      const { reason: _reason, ...noReason } = good[name];
      rejects({ ...base, ...wrap([noReason]) }, pattern);
      rejects({ ...base, ...wrap([good[name], noReason]) }, pattern);
      rejects({ ...base, ...wrap([noReason, good[name]]) }, pattern);
      rejects({ ...base, ...wrap([{ ...good[name], reason: "" }]) }, pattern);
      rejects({ ...base, ...wrap("x") }, /must be a list/);
      rejects({ ...base, ...wrap(["x"]) }, /must be an object/);
      for (const field of Object.keys(good[name]).filter(
        (f) => f !== "reason" && f !== "replace",
      )) {
        const { [field]: _dropped, ...partial } = good[name];
        rejects(
          { ...base, ...wrap([partial]) },
          new RegExp(field === "files" ? "non-empty `files` list" : `needs ${field}`),
        );
        rejects(
          { ...base, ...wrap([{ ...good[name], [field]: field === "files" ? [] : "" }]) },
          new RegExp(field === "files" ? "non-empty `files` list" : `needs ${field}`),
        );
      }
    });
  }

  it("rejects bad literals, keep scopes, maps and lists", () => {
    rejects({ ...base, literals: [{ find: "a", reason: "r" }] }, /literal needs find and replace/);
    rejects({ ...base, literals: [{ replace: "b", reason: "r" }] }, /literals entry needs find/);
    rejects(
      { ...base, literals: [{ find: "a", replace: "ab", reason: "r" }] },
      /literal replace contains find/,
    );
    rejects(
      { ...base, literals: [{ find: "a", replace: "b", files: "x", reason: "r" }] },
      /literal files must be a non-empty list/,
    );
    rejects(
      { ...base, literals: [{ find: "a", replace: "b", files: [], reason: "r" }] },
      /literal files must be a non-empty list/,
    );
    rejects(
      { ...base, literals: [{ file: "src/a.ts", find: "a", replace: "b", reason: "r" }] },
      /literal has a `file` field/,
    );
    rejects({ ...base, keep: [{ text: "a", files: "x", reason: "r" }] }, /non-empty `files` list/);
    rejects({ ...base, keep: [{ text: "a", files: [1], reason: "r" }] }, /non-empty `files` list/);
    rejects({ ...base, keep: [{ text: "", files: ["x"], reason: "r" }] }, /keep entry needs text/);
    rejects({ ...base, urls: { "": "x.example" } }, /urls entries need/);
    rejects({ ...base, urls: { "a.example": "" } }, /urls entries need/);
    rejects({ ...base, urls: { "a.example": 5 } }, /urls entries need/);
    rejects({ ...base, urls: [] }, /`urls` must be an object/);
    rejects({ ...base, urls: { "rakazo.com": "x.RAKAZO.com" } }, /urls target contains its key/);
    rejects({ ...base, variants: { Rakazos: "Rakazos!" } }, /variants target contains its key/);
    rejects({ ...base, assets: { "a.png": "" } }, /assets entries need/);
    rejects({ ...base, include: [1] }, /`include` must be a list of non-empty strings/);
    rejects({ ...base, include: ["a", ""] }, /`include` must be a list of non-empty strings/);
    rejects({ ...base, include: "src/**" }, /`include` must be a list of non-empty strings/);
    rejects({ ...base, leak: [""] }, /`leak` must be a list/);
    rejects({ ...base, leakWords: [3] }, /`leakWords` must be a list/);
    rejects(
      { ...base, placeholders: ["dozo.example", ""] },
      /`placeholders` must be a list of non-empty strings/,
    );
    rejects({ ...base, anchored: {} }, /`anchored` must be a list/);
    rejects({ ...base, anchored: ["x"] }, /anchored rule needs file, find, replace and reason/);
    rejects(
      { ...base, anchored: [{ file: "a", find: "b", replace: "c", reason: "r", requires: "x" }] },
      /requires must be a list of paths/,
    );
    rejects({ ...base, to: "Rakazo2" }, /`to` must not contain `from`/);
  });

  it("allow.paths lists exact names: a wildcard is a config error, and the old allow.images key says what it became", () => {
    for (const glob of ["src/rakazo-*", "src/rakazo-?", "**/rakazo-x", "src/*"]) {
      rejects(
        { ...base, allow: { paths: [{ glob, reason: "r" }] } },
        /allow\.paths lists exact names, not globs/,
      );
    }
    rejects(
      { ...base, allow: { images: [{ glob: "x.png", reason: "r" }] } },
      /`allow\.images` was renamed `allow\.binary`/,
    );
  });

  it("allow.text count is a whole number of 1 or more", () => {
    const text = (count) => ({
      ...base,
      allow: { text: [{ file: "src/a.ts", text: "x", reason: "r", count }] },
    });
    for (const count of [0, -1, 1.5, "2", null, []])
      rejects(text(count), /allow\.text count must be a whole number of 1 or more/);
    const file = path.join(tempDir(), "brand.json");
    fs.writeFileSync(file, JSON.stringify(text(2)));
    assert.equal(loadConfig(file).allow.text[0].count, 2);
  });

  it("accepts an empty replace in a literal, and an absent optional section", () => {
    const file = path.join(tempDir(), "brand.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ ...base, literals: [{ find: "a", replace: "", reason: "r" }] }),
    );
    const res = check(tree({ "src/a.ts": "x" }), file);
    assert.equal(res.status, 0, res.stderr);
  });
});

describe("command line", () => {
  for (const script of ["apply.mjs", "check.mjs"]) {
    it(`${script} asks for --root and rejects a root that is not a directory`, () => {
      const missing = bareRun(script);
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, new RegExp(`usage: ${script.replace(".", "\\.")} --root`));
      const file = path.join(tempDir(), "plain.txt");
      fs.writeFileSync(file, "x");
      for (const root of [file, path.join(tempDir(), "nope")]) {
        const res = bareRun(script, "--root", root);
        assert.equal(res.status, 2);
        assert.match(res.stderr, /is not a directory/);
      }
    });

    it(`${script} exits 2 on an unknown option, a repeated option, a missing value and a stray argument`, () => {
      const root = tree({ "src/a.ts": "x" });
      const config = configFile();
      const cases = [
        [["--strcit"], /unknown option --strcit/],
        [["--constructor"], /unknown option --constructor/],
        [["--toString"], /unknown option --toString/],
        [["--check-all"], /unknown option/],
        [["--config"], /--config needs a value/],
        [["--config", "--strict"], /--config needs a value/],
        [["--root", root, "--root", root], /--root given twice/],
        [["--root", root, "stray"], /unexpected argument stray/],
        [["--root"], /--root needs a value/],
        [["--root", "--launch"], /--root needs a value/],
      ];
      for (const [argv, pattern] of cases) {
        const res = bareRun(script, ...(argv[0] === "--root" ? argv : ["--root", root, ...argv]));
        assert.equal(res.status, 2, argv.join(" "));
        assert.match(res.stderr, pattern, argv.join(" "));
      }
      assert.equal(
        bareRun(
          script,
          "--root",
          root,
          "--config",
          config,
          ...(script === "apply.mjs" ? ["--check"] : ["--launch"]),
        ).status,
        0,
      );
    });
  }

  it("--strcit does not turn strict off: a flag of the other script is unknown too", () => {
    const root = tree({ "src/a.ts": "x" });
    assert.equal(bareRun("check.mjs", "--root", root, "--strict").status, 2);
    assert.equal(bareRun("apply.mjs", "--root", root, "--launch").status, 2);
  });

  it("falls back to the shipped brand.json when --config is not given", () => {
    const root = tree({ "src/a.ts": "x" });
    const applied = bareRun("apply.mjs", "--root", root);
    assert.equal(applied.status, 2);
    assert.match(applied.stderr, /rule failure/);
    const checked = bareRun("check.mjs", "--root", root);
    assert.equal(checked.status, 2);
    // The list is capped at 50 lines and starts with the reviewed texts, which this tree lacks.
    const [entry] = shipped.allow.text;
    assert.ok(entry, "the shipped config reviews at least one text");
    assert.ok(
      checked.stderr.includes(`${entry.file}: allow.text ${entry.text} occurs 0 times`),
      checked.stderr,
    );
  });
});

// ---------------------------------------------------------------------------------------------

describe("shipped brand.json", () => {
  it("is valid, every entry has a reason, and its keys are unique", () => {
    loadConfig();
    for (const entry of [
      ...shipped.exclude,
      ...shipped.keep,
      ...shipped.allow.phrases,
      ...shipped.allow.text,
      ...shipped.allow.paths,
      ...shipped.allow.binary,
      ...shipped.literals,
      ...shipped.anchored,
    ]) {
      assert.ok(entry.reason, JSON.stringify(entry));
    }
    for (const entry of shipped.literals) assert.equal(entry.file, undefined, entry.find);
    const signIn = shipped.anchored.filter((rule) => rule.reason.startsWith("sign-in label"));
    // Each screen needs the import and its label. Onboarding also labels the provider picker.
    assert.deepEqual(signIn.map((rule) => rule.file).sort(), [
      "apps/mobile/components/models/model-sign-in-action.tsx",
      "apps/mobile/components/models/model-sign-in-action.tsx",
      "apps/web/src/pages/model-settings/connection-controls.tsx",
      "apps/web/src/pages/model-settings/connection-controls.tsx",
      "apps/web/src/pages/onboarding/use-onboarding-model.ts",
      "apps/web/src/pages/onboarding/use-onboarding-model.ts",
      "apps/web/src/pages/onboarding/use-onboarding-model.ts",
    ]);
    const anchored = shipped.anchored.map((rule) => `${rule.file}\0${rule.find}`);
    assert.equal(new Set(anchored).size, anchored.length);
    const texts = shipped.allow.text.map((e) => `${e.file}\0${e.text}`);
    assert.equal(new Set(texts).size, texts.length);
    for (const entry of [...shipped.keep, ...shipped.allow.phrases])
      assert.ok(
        !entry.files.some((f) => f === "**" || f === "**/*"),
        `${entry.text}: scoped to files`,
      );
  });

  /** A tree with one file holding `text`, branded with the shipped rules (no anchors, assets) and gated. */
  const brandAndGate = (rel, text) => {
    const file = path.join(tempDir(), "brand.json");
    fs.writeFileSync(file, JSON.stringify(withoutFiles));
    const root = tree({ [rel]: text });
    const applied = apply(root, file);
    assert.equal(applied.status, 0, applied.stderr);
    return { out: read(root, rel), gate: check(root, file) };
  };
  const sample = "apps/web/src/sample.ts";

  it("every url key: the sample is rewritten to its target and the gate is clean", () => {
    for (const [key, target] of Object.entries(shipped.urls)) {
      const { out, gate } = brandAndGate(sample, `const u = "${key}";\n`);
      assert.equal(out, `const u = "${target}";\n`, key);
      assert.equal(gate.status, 0, `${key}: ${gate.stderr}`);
    }
  });

  it("every variant: the sample is rewritten and the gate is clean", () => {
    for (const [from, to] of Object.entries(shipped.variants)) {
      const { out, gate } = brandAndGate(sample, `const u = "${from}";\n`);
      assert.equal(out, `const u = "${to}";\n`);
      assert.equal(gate.status, 0, gate.stderr);
    }
  });

  it("every keep entry: the sample stays as it is in its files and the gate is clean", () => {
    assert.ok(shipped.keep.length > 0);
    for (const entry of shipped.keep) {
      const rel = entry.files[0];
      const { out, gate } = brandAndGate(rel, `x = "${entry.text}";\n`);
      assert.equal(out, `x = "${entry.text}";\n`, entry.text);
      assert.equal(gate.status, 0, `${entry.text}: ${gate.stderr}`);
      const elsewhere = brandAndGate("apps/web/src/elsewhere.ts", `x = "${entry.text}";\n`);
      assert.notEqual(
        elsewhere.out,
        `x = "${entry.text}";\n`,
        `${entry.text} is kept only in its files`,
      );
    }
  });

  it("every literal: the sample is renamed in its files and the gate is clean", () => {
    assert.ok(shipped.literals.length > 0);
    for (const literal of shipped.literals) {
      const rel = literal.files?.[0] ?? sample;
      const { out, gate } = brandAndGate(rel, `x = "${literal.find}";\n`);
      assert.equal(out, `x = "${literal.replace}";\n`, literal.find);
      assert.equal(gate.status, 0, `${literal.find}: ${gate.stderr}`);
    }
  });

  it("every allow.phrases entry is clean in its files and a leak in a file outside them", () => {
    for (const entry of shipped.allow.phrases) {
      const { gate } = brandAndGate(entry.files[0], `x = ${entry.text};\n`);
      assert.equal(gate.status, 0, `${entry.text}: ${gate.stderr}`);
      const elsewhere = brandAndGate("apps/web/src/elsewhere.ts", `x = ${entry.text};\n`);
      assert.equal(elsewhere.gate.status, 2, `${entry.text} must not be reviewed elsewhere`);
    }
  });

  it("the compaction detector accepts both prefixes and apply is idempotent on it", () => {
    const rule = shipped.anchored.find((r) => r.file.endsWith("runtime-context.ts"));
    assert.ok(rule, "the shipped config has the runtime-context rule");
    const [helper] = rule.requires;
    const source = fs.readFileSync(new URL(`../../${helper}`, import.meta.url), "utf8");
    const root = tree({ [rule.file]: rule.find, [helper]: source });
    const only = bare({ include: ["packages/**"], keep: shipped.keep, anchored: [rule] });
    assert.equal(apply(root, only).status, 0);
    const once = read(root, rule.file);
    // COMPACTED_LEAD (turn-cache.ts) is the new prefix: the blanket rename makes it Dozo-owned.
    // The helper beside it knows the earlier one, which the keep entry leaves as it was saved.
    assert.match(once, /isCompactedSummary\(text\(message\), COMPACTED_LEAD\)/);
    assert.match(source, /"Rakazo-owned compacted context through message sequence "/);
    assert.equal(read(root, helper), source);
    assert.equal(apply(root, only).status, 0);
    assert.equal(read(root, rule.file), once);
    assert.equal(read(root, helper), source);
  });

  it("the gate has a scope for every shipped exclusion and image review", () => {
    assert.ok(shipped.exclude.every((e) => typeof e.glob === "string"));
    assert.ok(shipped.allow.paths.length >= 1);
  });
});

describe("the shipped rules reach the tree through a mini stage", () => {
  it("a branded sample with every kind of text is gate-clean, and leaves identifiers alone", () => {
    const file = path.join(tempDir(), "brand.json");
    fs.writeFileSync(file, JSON.stringify(withoutFiles));
    const root = tree({
      "apps/web/src/a.ts":
        'x = "Rakazo"; y = RakazoDesktop; z = "https://github.com/elie222/rakazo/blob/main/docs/x.md"; w = "@rakazo/core"; q = "RAKAZO_HOST"',
    });
    const res = apply(root, file);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(
      read(root, "apps/web/src/a.ts"),
      'x = "Dozo"; y = RakazoDesktop; z = "https://github.com/SSilistre-dev/dozo/blob/main/docs/x.md"; w = "@rakazo/core"; q = "RAKAZO_HOST"',
    );
    assert.equal(check(root, file).status, 0);
  });
});

describe("the shipped config, in literal values", () => {
  const config = loadConfig();

  it("names the brand, its variants and every URL as the fork ships them", () => {
    assert.equal(config.from, "Rakazo");
    assert.equal(config.to, "Dozo");
    assert.deepEqual(config.variants, { Rakazos: "Dozos" });
    assert.deepEqual(config.urls, { "github.com/elie222/rakazo": "github.com/SSilistre-dev/dozo" });
    assert.deepEqual(config.placeholders, ["dozo.example", "OWNER/"]);
    const counts = {};
    const sample = "Rakazo Rakazos RAKAZO rakazo Rakazo's RakazoPro Rakazo.icon";
    assert.equal(
      rewrite(sample, config, counts, "apps/web/src/x.ts"),
      "Dozo Dozos RAKAZO rakazo Dozo's RakazoPro Dozo.icon",
    );
    assert.equal(
      rewrite(
        'u = "https://github.com/elie222/rakazo/blob/main/docs/x.md"',
        config,
        {},
        "apps/web/src/x.ts",
      ),
      'u = "https://github.com/SSilistre-dev/dozo/blob/main/docs/x.md"',
    );
    // No URL map entry may write an address that does not exist.
    for (const target of Object.values(config.urls))
      assert.ok(!config.placeholders.some((p) => target.includes(p)), target);
  });

  it("OS junk with NUL bytes under a branded path is out of scope, not a UTF-16 failure", () => {
    const root = tree({
      "packages/core/src/a.ts": "Rakazo",
      "packages/core/.DS_Store": "\0\0Bud1\0",
      "packages/core/Thumbs.db": "\0\0",
    });
    const res = apply(
      root,
      bare({ include: ["packages/**"], exclude: shipped.exclude }),
      "--strict",
    );
    assert.equal(res.status, 0, res.stderr);
    assert.equal(read(root, "packages/core/src/a.ts"), "Dozo");
  });

  it("puts the scope where it is expected", () => {
    for (const rel of [
      "apps/web/e2e/a.ts",
      "packages/testkit/index.ts",
      "packages/core/src/x.test.ts",
      "packages/core/pnpm-lock.yaml",
      "packages/db/prisma/schema.prisma",
      "apps/web/node_modules/p/i.js",
      "packages/adapters/src/providers/integration/composio/composio-fake.ts",
      "apps/web/LICENSE",
      "packages/core/.DS_Store",
      "apps/web/src/Thumbs.db",
      "apps/mobile/.maestro/smoke.yaml",
      "apps/mobile/e2e/README.md",
      "apps/mobile/assets/sounds/warm-end.m4a",
      "apps/mobile/modules/rakazo-notifications/android/build.gradle",
      "apps/mobile/lib/notifications/push.test.ts",
    ]) {
      assert.equal(inScope(config, rel), false, `${rel} is excluded`);
    }
    for (const rel of [
      "apps/web/src/App.tsx",
      "apps/api/src/index.ts",
      "apps/worker/src/main.ts",
      "packages/core/src/index.ts",
      "infra/sandboxes/computer/Dockerfile",
    ]) {
      assert.equal(inScope(config, rel), true, `${rel} is in scope`);
    }
    for (const rel of [
      "apps/www/src/a.astro",
      "apps/desktop/src/main/main.ts",
      "apps/desktop/assets/es.lproj/InfoPlist.strings",
      "apps/desktop/assets/README.md",
      "docs/a.md",
      "README.md",
    ]) {
      assert.equal(inScope(config, rel), false, `${rel} is outside include`);
    }
    // Desktop: images only. Mobile: the whole app that the iOS build ships (dozo/mobile), ids and permission texts included.
    for (const rel of [
      "apps/mobile/app/a.tsx",
      "apps/mobile/app.json",
      "apps/mobile/ios-widgets/RakazoWidgets.swift",
      "apps/mobile/modules/rakazo-notifications/ios/RakazoIncomingCalls.swift",
      "apps/mobile/plugins/with-app-intents.js",
      "apps/desktop/assets/icon.png",
      "apps/desktop/assets/icon.ico",
      "apps/desktop/assets/new.icns",
      "apps/mobile/assets/splash-icon.png",
      "apps/mobile/ios-widgets/Assets.xcassets/AppMark.imageset/app-mark.png",
      "apps/mobile/src/img/a.svg",
    ]) {
      assert.equal(inScope(config, rel), true, `${rel} is in scope`);
    }
  });

  it("flags the same leak words", () => {
    assert.deepEqual(config.leak, [
      "rakazo.com",
      "elie222/rakazo",
      "elie222",
      "id6801531099",
      "RWwKa2Sn7h",
      "com.rakazo.app",
    ]);
    assert.deepEqual(config.leakWords, ["Elie"]);
  });

  it("lists the names allow.paths and allow.binary cover, and the allow.text entries that stand for more than one occurrence", () => {
    assert.deepEqual(
      config.allow.paths.map((entry) => entry.glob),
      [
        "apps/mobile/modules/rakazo-apple-speech",
        "apps/mobile/modules/rakazo-apple-speech/ios/RakazoAppleSpeech.podspec",
        "apps/mobile/modules/rakazo-apple-speech/ios/RakazoAppleSpeechModule.swift",
        "apps/mobile/modules/rakazo-tinyasr",
        "apps/mobile/modules/rakazo-tinyasr/ios/RakazoTinyAsr.podspec",
        "apps/mobile/modules/rakazo-tinyasr/ios/RakazoTinyAsrModule.swift",
        "infra/sandboxes/computer/rakazo-browser",
        "infra/sandboxes/computer/rakazo-browser.desktop",
        "infra/sandboxes/computer/rakazo-focus-or-launch",
        "infra/sandboxes/computer/rakazo-local-bin.sh",
        "infra/sandboxes/computer/rakazo-page-browser",
        "infra/sandboxes/computer/rakazo-browser-egress",
        "packages/ui-tokens/assets/Rakazo.icon",
        "apps/mobile/ios-intents/RakazoIntents.swift",
        "apps/mobile/ios-widgets/RakazoWidgets.swift",
        "apps/mobile/modules/rakazo-file-drop",
        "apps/mobile/modules/rakazo-file-drop/ios/RakazoFileDrop.podspec",
        "apps/mobile/modules/rakazo-file-drop/ios/RakazoFileDropModule.swift",
        "apps/mobile/modules/rakazo-fold-regions",
        "apps/mobile/modules/rakazo-fold-regions/ios/RakazoFoldRegions.podspec",
        "apps/mobile/modules/rakazo-fold-regions/ios/RakazoFoldRegionsModule.swift",
        "apps/mobile/modules/rakazo-list-scroll",
        "apps/mobile/modules/rakazo-list-scroll/ios/RakazoListScroll.podspec",
        "apps/mobile/modules/rakazo-list-scroll/ios/RakazoListScrollModule.swift",
        "apps/mobile/modules/rakazo-app-icon",
        "apps/mobile/modules/rakazo-app-icon/ios/RakazoAppIcon.podspec",
        "apps/mobile/modules/rakazo-app-icon/ios/RakazoAppIconModule.swift",
        "apps/mobile/modules/rakazo-sheet-layout",
        "apps/mobile/modules/rakazo-sheet-layout/ios/RakazoSheetLayout.podspec",
        "apps/mobile/modules/rakazo-sheet-layout/ios/RakazoSheetLayoutSubscriber.swift",
        "apps/mobile/modules/rakazo-network-cache",
        "apps/mobile/modules/rakazo-network-cache/ios/RakazoNetworkCache.podspec",
        "apps/mobile/modules/rakazo-network-cache/ios/RakazoNetworkCacheModule.swift",
        "apps/mobile/modules/rakazo-notifications",
        "apps/mobile/modules/rakazo-notifications/ios/RakazoIncomingCalls.swift",
        "apps/mobile/modules/rakazo-notifications/ios/RakazoNotifications.podspec",
        "apps/mobile/modules/rakazo-notifications/ios/RakazoWorkActivities.swift",
        "apps/mobile/modules/rakazo-pdf-view",
        "apps/mobile/modules/rakazo-pdf-view/ios/RakazoPdfView.podspec",
        "apps/mobile/modules/rakazo-pdf-view/ios/RakazoPdfViewModule.swift",
        "apps/mobile/modules/rakazo-voice-chat",
        "apps/mobile/modules/rakazo-voice-chat/ios/RakazoVoiceChat.podspec",
        "apps/mobile/modules/rakazo-voice-chat/ios/RakazoVoiceChatModule.swift",
        "apps/mobile/ios-watch/RakazoWatch.swift",
        "apps/mobile/ios-watch-complications/RakazoComplications.swift",
        "apps/mobile/modules/rakazo-calendar",
        "apps/mobile/modules/rakazo-calendar/ios/RakazoCalendar.podspec",
        "apps/mobile/modules/rakazo-calendar/ios/RakazoCalendarModule.swift",
        "apps/mobile/modules/rakazo-composer-keyboard",
        "apps/mobile/modules/rakazo-composer-keyboard/ios/RakazoComposerKeyboard.podspec",
        "apps/mobile/modules/rakazo-composer-keyboard/ios/RakazoComposerKeyboardModule.swift",
        "packages/core/src/agent-import/rakazo-bot.ts",
        "apps/mobile/modules/rakazo-app-usage",
        "apps/mobile/modules/rakazo-install-source",
        "packages/core/src/agent-import/rakazo-export.ts",
        "apps/mobile/modules/rakazo-live-audio",
        "apps/mobile/modules/rakazo-live-audio/ios/RakazoLiveAudio.podspec",
        "apps/mobile/modules/rakazo-live-audio/ios/RakazoLiveAudioModule.swift",
        "apps/mobile/modules/rakazo-notifications/ios/RakazoHomeBots.swift",
        "apps/mobile/ios-widgets/RakazoWidgets.entitlements",
        "apps/mobile/ios-watch-complications/ComplicationAssets.xcassets/RakazoIcon.imageset",
        "apps/mobile/ios-watch-complications/ComplicationAssets.xcassets/RakazoMark.imageset",
      ],
    );
    assert.deepEqual(
      config.allow.binary.map((entry) => entry.glob),
      [
        "apps/web/public/avatar-custom/anime.webp",
        "apps/web/public/avatar-custom/pixar.webp",
        "apps/web/public/avatar-custom/pixel.webp",
        "apps/web/public/tinyasr/tinyasr-relaxed.wasm",
        "apps/web/public/tinyasr/tinyasr.wasm",
        "packages/chat-ui/src/product-art/arch.webp",
        "packages/chat-ui/src/product-art/bags.webp",
        "packages/chat-ui/src/product-art/balcony.webp",
        "packages/chat-ui/src/product-art/dusk.webp",
      ],
      "only these reviewed binaries ship without an asset replacement",
    );
    assert.deepEqual(
      config.allow.text
        .filter((entry) => entry.count !== undefined)
        .map((entry) => [entry.file, entry.text, entry.count]),
      [
        [
          "apps/mobile/modules/rakazo-apple-speech/ios/RakazoAppleSpeechModule.swift",
          'domain: "RakazoAppleSpeech"',
          4,
        ],
        [
          "packages/adapters/src/providers/computer/local-vm/apple-container-sandbox.ts",
          "table inet rakazo",
          3,
        ],
        ["packages/adapters/src/secrets/secret-store-fake.ts", '"/rakazo"', 2],
        ["apps/mobile/components/media/pdf-preview.tsx", '"RakazoPdfView"', 2],
        ["apps/mobile/ios-intents/RakazoIntents.swift", "RakazoSession", 17],
        ["apps/mobile/lib/notifications/push.ts", '"RakazoNotifications"', 2],
        ["apps/mobile/components/composer/composer-keyboard.tsx", '"RakazoComposerKeyboard"', 2],
        // the self-hosted support prompt is switched off; its catalog entries (msgid and msgstr) can never show
        ...[
          "ar",
          "de",
          "en",
          "es",
          "fr",
          "he",
          "hi",
          "id",
          "it",
          "ja",
          "ko",
          "nl",
          "pl",
          "pt-BR",
          "ru",
          "th",
          "tr",
          "uk",
          "vi",
          "zh-CN",
          "zh-TW",
        ].map((locale) => [`packages/i18n/locales/${locale}/messages.po`, "support@rakazo.com", 2]),
        ["packages/core/src/agent-import/index.ts", '} from "./rakazo-bot.js";', 3],
        ["packages/core/src/agent-import/rakazo-bot.ts", 'from "./rakazo-export.js";', 2],
        ["packages/core/package.json", '"./src/agent-import/rakazo-export.ts"', 3],
        ["apps/mobile/lib/meetings/recording-device.ts", '"RakazoLiveAudio"', 2],
        ["apps/mobile/ios-watch-complications/RakazoComplications.swift", '"RakazoMark"', 2],
      ],
    );
    const { scanPath } = buildScanner(config);
    assert.deepEqual(scanPath("infra/sandboxes/computer/rakazo-local-bin.sh"), []);
    assert.deepEqual(scanPath("infra/sandboxes/computer/rakazo-evil"), [
      "infra/sandboxes/computer/rakazo-evil",
    ]);
    assert.deepEqual(scanPath("infra/sandboxes/computer/rakazo-browser.desktop.bak"), [
      "infra/sandboxes/computer/rakazo-browser.desktop.bak",
    ]);
  });
});

describe("the logo above sign-in", () => {
  const root = path.join(import.meta.dirname, "../..");
  const source = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

  it("is the drawing of the brand file: the same outlines, order, viewBox and band red", () => {
    const asset = source("dozo/brand/assets/logo-dark.svg");
    const component = source("packages/ui-web/src/dozo-logo.tsx");
    const css = source("packages/ui-web/src/dozo-shell.css");
    const approved = [...asset.matchAll(/<path fill="([^"]+)"[^>]* d="([^"]+)"/g)].map(
      ([, fill, d]) => [fill.toLowerCase(), d],
    );
    assert.equal(approved.length, 9);
    const band = approved.filter(([fill]) => fill !== "#f4f3f0");
    assert.equal(band.length, 4);
    assert.deepEqual(
      [...component.matchAll(/^\s*"(M[^"]+)"[,;]$/gm)].map(([, d]) => d),
      approved.map(([, d]) => d),
    );
    assert.ok(component.includes(`viewBox="${asset.match(/viewBox="([^"]+)"/)[1]}"`));
    assert.match(css, /\.dozo-logo-band \{\s*fill: var\(--dozo-brand-red\);/);
    assert.equal(css.match(/--dozo-brand-red: (#[0-9a-f]{6});/)[1], band[0][0]);
    assert.equal(new Set(band.map(([fill]) => fill)).size, 1);
  });
});

describe("the dragon in the app", () => {
  const root = path.join(import.meta.dirname, "../..");
  const source = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

  it("is the landing page's own drawing, never redrawn: the app's copies (mapped to apps/web/public) equal the site's files", () => {
    for (const [app, site] of [
      ["dozo/brand/assets/web/dozo-dragon-head.svg", "dozo/landing/dragon-head.svg"],
      ["dozo/brand/assets/web/dozo-dragon-asleep.svg", "dozo/landing/dragon-plans.svg"],
    ]) {
      assert.equal(source(app), source(site), `${app} differs from ${site}`);
    }
  });
});

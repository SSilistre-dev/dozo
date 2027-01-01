// Load the bundled pages with deferred Tauri replies so the order is under the test's control.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

function page(context, invoke, search = "") {
  const elements = new Map();
  const createElement = () => ({
    dataset: {},
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value); },
    hasAttribute(name) { return this.attributes.has(name); },
    removeAttribute(name) { this.attributes.delete(name); },
    addEventListener(event, listener) { this[event] = listener; },
    append(...children) { this.children = children; },
    replaceChildren(...children) { this.children = children; },
    focus() { document.activeElement = this; },
    select() {},
  });
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  };
  globalThis.document = {
    documentElement: {},
    createElement,
    getElementById: element,
    querySelectorAll: () => [],
  };
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  globalThis.location = { search };
  context.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.location;
  });
  return element;
}

test("a timed-out connection cannot interrupt a new address or a retry", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const probes = [];
  const el = page(context, async (command) => {
    if (command === "words") return { lang: "en", words: {} };
    if (command === "local_progress") return { state: "off" };
    if (command === "current_server") return "http://localhost:4000/";
    if (command === "connect") return new Promise((resolve) => probes.push(resolve));
    assert.fail(command);
  });
  await import("../desktop/ui/local.js?timeout");
  context.mock.timers.tick(20_000);
  assert.equal(el("unreachable").hidden, false);
  const retry = el("retry").click();
  await setImmediate();
  assert.equal(probes.length, 2);
  probes[0](false);
  await setImmediate();
  assert.equal(el("connecting").hidden, false);
  context.mock.timers.tick(20_000);
  assert.equal(el("unreachable").hidden, false);
  await el("change").click();
  el("address").value = "localhost:4001";
  probes[1](false);
  await retry;
  assert.equal(el("choose").hidden, false);
  assert.equal(el("address").value, "localhost:4001");
});

test("the server address describes its error and clears it when edited", async (context) => {
  const el = page(context, async (command) => {
    if (command === "words") return { lang: "en", words: {} };
    if (command === "local_progress") return { state: "off" };
    if (command === "current_server") return null;
    if (command === "set_server") throw "Invalid server";
    assert.fail(command);
  }, "?change");
  await import("../desktop/ui/local.js?change");
  el("address").value = "invalid";
  el("choose").submit({ preventDefault() {} });
  await setImmediate();
  assert.equal(el("invalid").textContent, "Invalid server");
  const html = readFileSync(new URL("../desktop/ui/index.html", import.meta.url), "utf8");
  const field = html.match(/<input\b[^>]*\bid="address"[^>]*>/)?.[0];
  assert.match(field, /aria-describedby="invalid"/);
  el("address").value = "localhost:4000";
  el("address").input();
  assert.equal(el("invalid").textContent, "");
  // Editing before a slow rejection arrives must also leave the corrected field clear.
  el("address").value = "invalid";
  el("choose").submit({ preventDefault() {} });
  el("address").value = "localhost:4001";
  el("address").input();
  await setImmediate();
  assert.equal(el("invalid").textContent, "");
});

test("a pending settings switch stays focusable and ignores repeat picks", async (context) => {
  const reply = Promise.withResolvers();
  let picks = 0;
  const el = page(context, async (command, args) => {
    if (command === "prefs_list") {
      if (args.seen) return new Promise(() => {});
      return { rows: [{ id: "keep-running", label: "Keep running", on: false }] };
    }
    assert.equal(command, "prefs_pick");
    picks++;
    return reply.promise;
  });
  await import("../desktop/ui/prefs.js");
  const button = el("rows").children[0].children[0];
  button.focus();
  const picked = button.click();
  button.click();
  assert.notEqual(button.disabled, true);
  assert.equal(button.attributes.get("aria-disabled"), "true");
  assert.equal(picks, 1);
  reply.resolve();
  await picked;
  assert.equal(button.hasAttribute("aria-disabled"), false);
  await button.click();
  assert.equal(picks, 2);
});

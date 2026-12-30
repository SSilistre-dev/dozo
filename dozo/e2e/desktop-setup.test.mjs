import assert from "node:assert/strict";
import { test } from "node:test";

test("a failed local server retry reports the new error on the visible screen", async (context) => {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        addEventListener(event, listener) {
          this[event] = listener;
        },
      });
    }
    return elements.get(id);
  };
  const invoke = async (command) => {
    switch (command) {
      case "words":
        return { lang: "en", words: {} };
      case "current_server":
        return null;
      case "local_progress":
        return { state: "failed", message: "Server failed to start" };
      case "use_this_computer":
        throw "Could not save settings";
      default:
        assert.fail(command);
    }
  };
  globalThis.document = { documentElement: {}, getElementById: element, querySelectorAll: () => [] };
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  globalThis.location = { search: "" };
  context.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.location;
  });
  await import("../desktop/ui/local.js");
  assert.equal(element("failure").textContent, "Server failed to start");
  await element("local-retry").click();
  assert.equal(element("failed").hidden, false);
  assert.equal(element("failure").textContent, "Could not save settings");
});

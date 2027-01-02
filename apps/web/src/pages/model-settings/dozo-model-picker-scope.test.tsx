// @vitest-environment ctrl-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatModelPicker } from "../shell/chat/chat-model-picker";
import { RoleModelPicker } from "./role-model-picker";

const models = ["Orchard", "Harbor"].flatMap((maker) =>
  Array.from({ length: 6 }, (_, i) => ({
    id: `${maker.toLowerCase()}/model-${i}`,
    label: `${maker}: Model ${i}`,
    provider: "fixture",
    providerName: "Bridge",
    modelRouter: true,
    billing: "",
    credentialId: "sample",
  })),
);
const choices = models.map((m) => ({
  ...m,
  key: m.id,
  modelLabel: m.label,
  modelId: m.id,
  providerLabel: m.providerName,
}));

const rows = () => [...document.querySelectorAll<HTMLElement>("[cmdk-item]")];
const back = () => document.querySelector<HTMLButtonElement>("button:has(svg.lucide-chevron-left)");
async function search(value: string) {
  const el = document.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it.each(["chat", "role"])(
  "keeps %s search and Back inside the chosen maker even without matches",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView = () => {};
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const pick = vi.fn();
    const connect = vi.fn();
    const click = async (label: string) =>
      act(async () =>
        rows()
          .find((r) => r.textContent === label)!
          .click(),
      );
    try {
      await act(async () =>
        root.render(
          kind === "chat" ? (
            <ChatModelPicker
              compact
              choices={choices}
              value=""
              onChange={pick}
              connectProviders={[{ provider: "local", label: "Local CLI" }]}
              onConnectProvider={connect}
            />
          ) : (
            <RoleModelPicker
              trigger={<button type="button">Choose</button>}
              label="Choose"
              options={models}
              providers={[{ id: "local", name: "Local CLI" }]}
              onPick={pick}
              onConnect={connect}
            />
          ),
        ),
      );
      await act(async () => host.querySelector("button")!.click());
      await click("Bridge");
      await click("Orchard");
      await search("model-4");
      expect(rows().map((row) => row.textContent)).toEqual(["Model 4"]);
      for (const term of ["Harbor", "Local CLI", "Zzzz88"]) {
        await search(term);
        expect.soft(rows()).toHaveLength(0);
        expect.soft(back()?.textContent).toBe("Orchard");
      }
      await act(async () => back()?.click());
      expect(back()?.textContent).toBe("Bridge");
      await search("Harbor");
      expect(rows()).toHaveLength(6);
      await search("Local CLI");
      expect(rows()).toHaveLength(0);
      await act(async () => back()!.click());
      expect(back()).toBeNull();
      expect(rows()).toHaveLength(1);
      expect(rows()[0]?.textContent).toContain("Local CLI");
      expect(connect).not.toHaveBeenCalled();
      await search("harbor/model-4");
      await click("Model 4");
      expect(pick).toHaveBeenCalledExactlyOnceWith(
        kind === "chat" ? "harbor/model-4" : models.at(-2),
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

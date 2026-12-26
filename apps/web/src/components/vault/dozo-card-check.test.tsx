// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";
import type { VaultEditorInitial, VaultEditorResult } from "./VaultItemEditor";
import { VaultItemEditorPage } from "./VaultItemEditor";

// Runs on the branded tree, where the anchored rules put these checks into the card form.

const VISA = "4242424242424242";
const onSave = vi.fn(async (_result: VaultEditorResult) => {});
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  onSave.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(initial?: VaultEditorInitial) {
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <VaultItemEditorPage
          kind="card"
          mode={initial ? "edit" : "new"}
          heading="Card"
          initial={initial}
          onBack={() => {}}
          onSave={onSave}
          failureText={() => "failed"}
        />
      </I18nProvider>,
    ),
  );
}

const input = (label: string) => {
  const found = [...host.querySelectorAll("label")].find((node) => node.textContent === label);
  return host.querySelector(`#${CSS.escape(found?.htmlFor ?? "")}`) as HTMLInputElement;
};
const save = () => host.querySelector('[data-testid="vault-editor-save"]') as HTMLButtonElement;
/** The message a screen reader reads with a field, or null when it has none. */
const described = (label: string) => {
  const id = input(label).getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
};

async function type(label: string, value: string) {
  const field = input(label);
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function leave(label: string) {
  await act(async () => input(label).blur());
}
async function fill(number: string, expiry: string, cvc = "123") {
  await type("Card number", number);
  await type("Expiry", expiry);
  await type("Security code", cvc);
}
async function trySave() {
  await act(async () => save().click());
}

describe("the card form says which field is wrong", () => {
  it("says nothing until a field is left, then ties the message to it", async () => {
    await render();
    await type("Card number", "4242424242424241");
    expect(described("Card number")).toBeNull();
    await leave("Card number");
    expect(described("Card number")).toBe("Enter a valid card number.");
    expect(input("Card number").getAttribute("aria-invalid")).toBe("true");
    await type("Card number", VISA);
    expect(described("Card number")).toBeNull();
  });

  it("keeps Save on, and a save with wrong fields names each and focuses the first", async () => {
    await render();
    await type("Expiry", "13/30");
    await type("Security code", "12");
    expect(save().disabled).toBe(false);
    await trySave();
    expect(onSave).not.toHaveBeenCalled();
    expect(described("Card number")).toBe("Enter a valid card number.");
    expect(described("Expiry")).toBe("Enter the expiry as MM/YY.");
    expect(described("Security code")).toBe("Enter the 3 or 4 digits of the security code.");
    expect(document.activeElement).toBe(input("Card number"));
  });

  it("refuses a card whose month has passed, saying so before Save", async () => {
    await render();
    await fill(VISA, "01/20");
    expect(described("Expiry")).toBe("This card has expired.");
    await trySave();
    expect(onSave).not.toHaveBeenCalled();
    expect(described("Expiry")).toBe("This card has expired.");
    expect(document.activeElement).toBe(input("Expiry"));
  });

  it("saves a card in date", async () => {
    await render();
    await fill(VISA, "12/99");
    await leave("Card number");
    await trySave();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(JSON.parse(onSave.mock.calls[0]![0].value!)).toMatchObject({
      number: VISA,
      expMonth: 12,
      expYear: 2099,
    });
    // The save empties the number it sent; that is not a wrong number.
    expect(input("Card number").value).toBe("");
    expect(described("Card number")).toBeNull();
  });

  it("keeps the name on a card to what a card holds", async () => {
    await render();
    expect(input("Name on card").maxLength).toBe(200);
  });

  it("still saves a card stored before it expired, while it keeps its expiry", async () => {
    await render({ card: { number: VISA, expMonth: 1, expYear: 2020, cvc: "123" } });
    await trySave();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(described("Expiry")).toBeNull();
  });
});

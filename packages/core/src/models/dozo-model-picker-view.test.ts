import { expect, it } from "vitest";
import type { ModelPickerPath } from "./model-picker-view.js";
import { buildModelPickerView } from "./model-picker-view.js";
import type { ChatModelChoice } from "./model-providers.js";

function router(providerLabel: string, vendor: string): ChatModelChoice {
  return {
    key: `${providerLabel}:${vendor}`,
    label: `${vendor}: One (${providerLabel})`,
    modelLabel: `${vendor}: One`,
    provider: "openai-compatible",
    providerLabel,
    modelRouter: true,
    modelId: `${vendor}/one`,
  };
}

const first = router("Local", "Orchard");
const sibling = router("Local", "Harbor");
const elsewhere = router("Remote", "Orchard");
const base = { key: "", label: "Default" };
const catalog = [base, first, sibling, elsewhere];
const view = (choices: ChatModelChoice[], path: ModelPickerPath, matches?: string[]) =>
  buildModelPickerView(choices, {
    path,
    selectedKey: first.key,
    searching: !!matches,
    visibleKeys: matches && new Set(matches),
    expanded: new Set(),
  });

function paths() {
  const local = view(catalog, {}).drillRows.find((row) => row.label === "Local")!.nextPath;
  const orchard = view(catalog, local).drillRows.find((row) => row.label === "Orchard")!.nextPath;
  return { local, orchard };
}

it("intersects search matches with each level, including same-name models on two connections", () => {
  const { local, orchard } = paths();
  const matches = [base.key, sibling.key, elsewhere.key];
  const keys = (path: ModelPickerPath) =>
    view(catalog, path, matches).sections.flatMap((section) => section.data.map((row) => row.key));
  expect(keys(orchard)).toEqual([]);
  expect(keys(local)).toEqual([sibling.key]);
  expect(keys({}).sort()).toEqual([...matches].sort());
});

it("resolves navigation against the current catalog even when no results match", () => {
  const { local, orchard } = paths();
  const empty = view(catalog, orchard, []);
  expect(empty.title).toBe("Orchard");
  expect(empty.parentPath).toEqual(local);
  expect(empty.sections).toEqual([]);
  const withoutVendor = view([sibling, elsewhere], orchard, [sibling.key]);
  expect(withoutVendor.title).toBe("Local");
  expect(withoutVendor.parentPath).toEqual({});
  expect(withoutVendor.sections[0]?.data.map((row) => row.key)).toEqual([sibling.key]);
  const disconnected = view([elsewhere], orchard, [first.key]);
  expect(disconnected.parentPath).toBeUndefined();
  expect(disconnected.title).toBeUndefined();
  expect(disconnected.sections).toEqual([]);
});

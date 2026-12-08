// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@rakazo/ui-web", () => ({
  OptionSelect: ({
    options,
    value,
    onValueChange,
    ...props
  }: {
    options: { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
  } & Omit<ComponentProps<"select">, "value" | "onChange">) => (
    <select {...props} value={value} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("./settings/SettingsRows", () => ({
  SettingsRow: ({ label, control }: { label: ReactNode; control: ReactNode }) => (
    <div>
      {label}
      {control}
    </div>
  ),
}));

import {
  dozoDeviceNotifies,
  dozoDeviceNotifyPreference,
} from "../lib/preferences/dozo-device-notify";
import { DozoDeviceNotifyRow } from "./dozo-device-notify-row";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  dozoDeviceNotifyPreference.set("all");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("keeps this device's level on the device and lets through only what it allows", async () => {
  await act(async () => root.render(<DozoDeviceNotifyRow />));
  const select = container.querySelector("select")!;
  expect(container.textContent).toContain("Notifications on this device");
  expect(select.value).toBe("all");
  expect(dozoDeviceNotifies("completion")).toBe(true);

  await act(async () => {
    select.value = "needed";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(localStorage.getItem("dozo.notifications.device")).toBe("needed");
  expect(dozoDeviceNotifies("completion")).toBe(false);
  expect(dozoDeviceNotifies("help")).toBe(true);

  dozoDeviceNotifyPreference.set("off");
  expect(dozoDeviceNotifies("failure")).toBe(false);
  dozoDeviceNotifyPreference.set("all");
  expect(localStorage.getItem("dozo.notifications.device")).toBeNull();
});

it("takes a level saved in another tab, and reads anything unknown as all", () => {
  const saved = (value: string) => {
    localStorage.setItem("dozo.notifications.device", value);
    window.dispatchEvent(
      new StorageEvent("storage", { key: "dozo.notifications.device", storageArea: localStorage }),
    );
  };
  saved("off");
  expect(dozoDeviceNotifyPreference.get()).toBe("off");
  saved("loud");
  expect(dozoDeviceNotifyPreference.get()).toBe("all");
});

import { bestEffort } from "@rakazo/logging/best-effort";
import { requireOptionalNativeModule } from "expo-modules-core";

export type DozoWidgetSnapshot = {
  signedIn: boolean;
  approvals: number;
  unreadChats: number;
  approvalsUrl: string;
  inboxUrl: string;
};

export type DozoShortcutItem = {
  id: string;
  title: string;
  subtitle?: string;
  url: string;
  icon: "compose" | "approval";
};

// Android has only setShortcutItems, and runs it at once; iOS runs it on the main thread.
type HomeScreenModule = {
  setWidgetSnapshot?(json: string): void;
  setShortcutItems?(items: DozoShortcutItem[]): Promise<void> | undefined;
  takePendingShortcutUrl?(): string | null;
  refreshSiriShortcuts?(): void;
  addListener(event: "onShortcut", listener: (event: { url: string }) => void): {
    remove(): void;
  };
};

// modules/dozo-home-screen. Absent on web and in builds made before the module existed.
function native(): HomeScreenModule | null {
  return requireOptionalNativeModule<HomeScreenModule>("DozoHomeScreen");
}

export function setWidgetSnapshot(snapshot: DozoWidgetSnapshot): void {
  native()?.setWidgetSnapshot?.(JSON.stringify(snapshot));
}

export function setShortcutItems(items: DozoShortcutItem[]): void {
  void bestEffort("set the quick actions", native()?.setShortcutItems?.(items));
}

export function takePendingShortcutUrl(): string | null {
  return native()?.takePendingShortcutUrl?.() ?? null;
}

export function addShortcutListener(listener: (url: string) => void): { remove(): void } {
  return native()?.addListener("onShortcut", ({ url }) => listener(url)) ?? { remove() {} };
}

export function refreshSiriShortcuts(): void {
  native()?.refreshSiriShortcuts?.();
}

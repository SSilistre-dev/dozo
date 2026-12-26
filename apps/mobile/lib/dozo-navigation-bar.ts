import { bestEffort } from "@rakazo/logging/best-effort";
import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect } from "react";

type SystemBars = { setSystemBarsLight(light: boolean): Promise<void> };

/**
 * Android's navigation bar follows the app's own Light or Dark choice, as the status bar does: it
 * was left at the system's mode, so a dark app on a light phone had a near-white button bar. The
 * status bar is set with it, the same way the root layout's status bar is.
 * modules/dozo-system-bars is Android only, so elsewhere this does nothing. The root layout calls
 * it beside its status bar (brand.json).
 */
export function useDozoNavigationBar(light: boolean) {
  useEffect(() => {
    const bars = requireOptionalNativeModule<SystemBars>("DozoSystemBars");
    if (bars) void bestEffort("match the navigation bar", bars.setSystemBarsLight(light));
  }, [light]);
}

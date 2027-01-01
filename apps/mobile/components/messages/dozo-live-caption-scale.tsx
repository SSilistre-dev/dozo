import { MAX_FONT_SCALE } from "@rakazo/ui-tokens";
import type { ReactElement } from "react";
import { createContext } from "react";
import { useWindowDimensions } from "react-native";

export const LiveCaptionScale = createContext<number | undefined>(undefined);

/** One subscription for the live list. Only the cached user text needs a fresh native measurement. */
export function LiveCaptions({ children }: { children: ReactElement }) {
  const { fontScale } = useWindowDimensions();
  return (
    <LiveCaptionScale value={Math.min(fontScale, MAX_FONT_SCALE)}>{children}</LiveCaptionScale>
  );
}

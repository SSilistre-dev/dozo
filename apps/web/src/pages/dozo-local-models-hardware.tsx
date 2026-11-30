/** The hardware the model estimator starts from: the graphics renderer and the pickers. */

import { useLingui } from "@lingui/react/macro";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rakazo/ui-web";
import type { HardwareEntry } from "../lib/dozo-local-model-fit";

/** The graphics renderer string the browser reports, or null when it will not say. */
export function readGpuRenderer(): string | null {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return null;
    try {
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      if (!info) return null;
      const renderer: unknown = gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
      return typeof renderer === "string" && renderer ? renderer : null;
    } finally {
      // Every path lets go of the context; a page keeps only a few.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    return null;
  }
}

const lowest = (values: readonly number[]) => Math.min(...values);

/** The chosen memory when this hardware offers it, else its smallest option. */
export function pickMemory(entry: HardwareEntry | null, choice: number | null): number | null {
  if (!entry) return null;
  if (choice !== null && entry.memoryGB.includes(choice)) return choice;
  return lowest(entry.memoryGB);
}

export function HardwarePickers({
  hardware,
  hardwareId,
  entry,
  memoryGB,
  onHardware,
  onMemory,
}: {
  hardware: readonly HardwareEntry[];
  hardwareId: string | null;
  entry: HardwareEntry | null;
  memoryGB: number | null;
  onHardware: (id: string) => void;
  onMemory: (gb: number) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex flex-wrap gap-2">
      <Select
        value={hardwareId}
        onValueChange={(value) => {
          if (typeof value !== "string" || !value) return;
          onHardware(value);
        }}
        items={hardware.map((item) => ({ value: item.id, label: item.label }))}
      >
        <SelectTrigger aria-label={t`Hardware`} className="rounded-full">
          <SelectValue placeholder={t`Hardware`} />
        </SelectTrigger>
        <SelectContent>
          {hardware.map((item) => (
            <SelectItem key={item.id} value={item.id}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {entry && memoryGB !== null ? (
        <Select
          value={String(memoryGB)}
          onValueChange={(value) => {
            if (typeof value !== "string" || !value) return;
            onMemory(Number(value));
          }}
          items={entry.memoryGB.map((gb) => ({ value: String(gb), label: t`${gb} GB` }))}
        >
          <SelectTrigger aria-label={t`Memory`} className="rounded-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {entry.memoryGB.map((gb) => (
              <SelectItem key={gb} value={String(gb)}>
                {t`${gb} GB`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}

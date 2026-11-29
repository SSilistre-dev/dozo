import { ComputerSizeSchema } from "@rakazo/contracts";
import { sandboxKindCapabilities } from "./computers/sandbox/sandbox-kind-capabilities.js";
import { computerLimitsInstruction } from "./dozo-computer-tools.prompt.js";

/**
 * The line telling a bot what its computer can hold, leading space included, or nothing where the
 * provider does not declare what the plan's size gives (the size alone says nothing of the machine).
 */
export function computerLimitsLine(kind: string, size: string | null | undefined): string {
  const parsed = ComputerSizeSchema.safeParse(size).data;
  const spec = parsed && sandboxKindCapabilities(kind).sizeSpec?.(parsed);
  return spec ? ` ${computerLimitsInstruction(spec)}` : "";
}

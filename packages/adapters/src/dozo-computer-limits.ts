import { ComputerSizeSchema } from "@rakazo/contracts";
import { sandboxKindCapabilities } from "./computers/sandbox/sandbox-kind-capabilities.js";
import { computerLimitsInstruction } from "./dozo-computer-tools.prompt.js";

interface StoredSize {
  size?: string | null;
  runningSize?: string | null;
  runningSizeSince?: Date | null;
  runningSince?: Date | null;
}

/**
 * The size the computer runs with: the running stretch's own while it is up (a plan change waits
 * for the next start), else the one chosen.
 */
function effectiveSize(computer: StoredSize): string | null | undefined {
  const sameStretch =
    computer.runningSince &&
    computer.runningSizeSince?.getTime() === computer.runningSince.getTime();
  return sameStretch && computer.runningSize ? computer.runningSize : computer.size;
}

/**
 * The line telling a bot what its computer can hold, leading space included, or nothing where the
 * provider does not declare what the size gives (the size alone says nothing of the machine).
 */
export function computerLimitsLine(kind: string, computer: StoredSize): string {
  const size = ComputerSizeSchema.safeParse(effectiveSize(computer)).data;
  const spec = size && sandboxKindCapabilities(kind).sizeSpec?.(size);
  return spec ? ` ${computerLimitsInstruction(spec)}` : "";
}

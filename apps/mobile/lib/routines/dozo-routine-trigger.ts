import type { Routine } from "@rakazo/contracts";
import type { MobileRoutineDraft } from "./routine-draft";
import { routineSaveRequest } from "./routine-draft";

/**
 * Whether a routine form has a trigger, by the check Save itself runs, so the form can keep Save
 * off and say "Choose a trigger" as the web editor does (brand.json). A space event still waiting
 * for its topic counts: a trigger was chosen, its topic is a different message.
 */
export function dozoRoutineHasTrigger(
  draft: MobileRoutineDraft,
  routine: Routine | null,
  copyOf: Routine | null,
): boolean {
  const request = routineSaveRequest(
    { ...draft, name: "-", prompt: "-" },
    routine,
    "",
    "UTC",
    copyOf,
  );
  return !("error" in request && request.error === "trigger");
}

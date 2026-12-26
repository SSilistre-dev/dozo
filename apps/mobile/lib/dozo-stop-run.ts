import type { LiveThreadRun } from "@rakazo/core";
import { activeThreadRuns, isRunWaitingOnUser, isRunWorking } from "@rakazo/core";
import { useState } from "react";
import type { DozoChatRef } from "./dozo-chat-target";
import { dozoChatTarget } from "./dozo-chat-target";
import { useSave } from "./query/query";

export type DozoStop = { stop: () => void; stopping: boolean };

/**
 * Stop for the chat on screen, as the web composer has it: offered while any of the chat's runs is
 * working or waiting on the user, and the server decides who may stop it. After a stop is sent it
 * stays stopping until those runs leave the chat; a run started after them can be stopped again.
 */
export function useDozoStop(
  chat: DozoChatRef,
  snap: { run: LiveThreadRun | null; activeRuns?: LiveThreadRun[] } | null | undefined,
  onFailed: (error: Error) => void,
): DozoStop | null {
  const runs = activeThreadRuns(snap ?? null)
    .filter((run) => isRunWorking(run.status) || isRunWaitingOnUser(run.status))
    .map((run) => run.id)
    .join(" ");
  const [stopped, setStopped] = useState<string | null>(null);
  const save = useSave({
    save: (_, send) => send("threads/stop", dozoChatTarget(chat)),
    onFailed: (error) => {
      setStopped(null);
      onFailed(error);
    },
  });
  if (!runs) return null;
  return {
    stopping: stopped === runs,
    stop: () => {
      if (stopped === runs) return;
      setStopped(runs);
      save.run();
    },
  };
}

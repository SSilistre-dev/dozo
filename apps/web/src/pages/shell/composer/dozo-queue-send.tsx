import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { ListEnd } from "lucide-react";
import type { ComponentProps } from "react";
import { createContext, useContext } from "react";
import { IconTooltip } from "../../../components/IconTooltip";
import { ComposerActions as UpstreamActions } from "./composer-parts";

/**
 * Turns one run of the composer's own send into queueing the draft; null where the draft cannot be
 * queued (a group, an extra chat, attachments or a reply).
 */
export const DozoQueueSend = createContext<((send: () => void) => void) | null>(null);

/**
 * Upstream's composer actions. While a turn runs and the draft can go, Queue sits before Send:
 * Send still folds the draft into the running turn, Queue keeps it for the turn after. The queue
 * keeps text only, so a draft with something picked in it (a teammate, a routine, a skill) has none.
 */
export function ComposerActions({
  dozoPicked,
  ...given
}: ComponentProps<typeof UpstreamActions> & { dozoPicked?: boolean }) {
  const queue = useContext(DozoQueueSend);
  const { t } = useLingui();
  // Sending empties the draft, so the voice button takes Send's place and Stop appears beside it:
  // the second click of a double click on Send would land on one of them.
  const { voiceCall, talk, onStop } = given;
  const props = {
    ...given,
    voiceCall: voiceCall && { ...voiceCall, open: firstClick(voiceCall.open) },
    talk: { ...talk, startHandsFree: firstClick(talk.startHandsFree) },
    onStop: firstClick(onStop),
  };
  if (!queue || !props.running || props.sendDisabled || dozoPicked) {
    return <UpstreamActions {...props} />;
  }
  const button = (
    <IconTooltip label={t`Queue`}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t`Queue`}
        onClick={() => queue(props.onSend)}
        className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
      >
        <ListEnd size={16} strokeWidth={2} />
      </Button>
    </IconTooltip>
  );
  return (
    <UpstreamActions
      {...props}
      modelPicker={
        <>
          {props.modelPicker}
          {button}
        </>
      }
    />
  );
}

/** Runs `run` for a click, a key press or a tap, not for the later clicks of a double click. */
export function firstClick(run: () => void) {
  return (event?: { detail?: number }) => {
    if ((event?.detail ?? 0) > 1) return;
    run();
  };
}

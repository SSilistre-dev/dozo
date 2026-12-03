import type { Bot } from "@rakazo/contracts";
import { MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import { knownServerText } from "@rakazo/i18n/run-error";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../../lib/query/query";

/**
 * Above a bot chat's composer while the account has no model: the sentence a refused send gets,
 * as the link to Models it becomes after one, so a person who skipped the model step sees it before
 * typing. It leaves with the account read, which Models refreshes on connect. Not shown for a bot
 * with a model of its own (it may run), in a group, or while the composer already says it.
 */
export function DozoModelNeeded({
  bot,
  said,
  onOpen,
}: {
  bot: Bot | undefined;
  said: boolean;
  onOpen: () => void;
}) {
  const me = useQuery(useSpaceQueries().me.queryOptions()).data;
  if (!me?.needsModel || !bot || bot.modelId || said) return null;
  return (
    <div className="pointer-events-auto bg-background px-6 pb-2 text-center text-body-sm text-muted-foreground">
      <button
        type="button"
        data-testid="dozo-model-needed"
        onClick={onOpen}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {knownServerText(MODEL_REQUIRED_SEND_ERROR)}
      </button>
    </div>
  );
}

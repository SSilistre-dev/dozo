import { Trans, useLingui } from "@lingui/react/macro";
import type { DozoBotTrustLevel } from "@rakazo/contracts";
import { DOZO_BOT_TRUST_LEVELS } from "@rakazo/contracts";
import { OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { toastError } from "../../lib/dozo-error-text";
import { useQueryUserId, useSave } from "../../lib/query/query";
import { useSpaceRpc } from "../../lib/query/space-rpc";

/**
 * How the bot's actions are approved in your runs of it; only its owner can change it. Nothing
 * shows until the level is read. Under the model pool's key, so the roster signal a save sends
 * reads it again for every member.
 */
export function DozoBotTrustRow({ botId, spaceId }: { botId: string; spaceId: string }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const key = ["dozoModelPool", "botTrust", useQueryUserId(), spaceId, botId];
  const read = useQuery({ queryKey: key, queryFn: () => rpc.dozoBotTrust.get({ botId }) }).data;
  const save = useSave({
    save: (level: DozoBotTrustLevel, client) => client.dozoBotTrust.set({ botId, level }),
    stale: [key],
    onFailed: (error) => toastError(t`Could not save`, error),
  });
  if (!read) return null;
  const level = save.pending && save.input ? save.input : read.level;
  // Trusted is refused while the organization has Never ask off; one set before can be taken away.
  const canTrust = read.canTrust !== false;
  const levels = DOZO_BOT_TRUST_LEVELS.filter(
    (value) => value !== "trusted" || canTrust || value === level,
  );
  const labels: Record<DozoBotTrustLevel, string> = {
    default: t`Default`,
    always_ask: t`Always ask`,
    trusted: t`Trusted`,
  };
  const id = `dozo-bot-trust-${botId}`;
  return (
    <>
      <label
        htmlFor={id}
        className="flex min-h-12 items-center justify-between gap-3 text-body text-foreground"
      >
        <Trans>Approvals</Trans>
        <OptionSelect
          id={id}
          className="w-fit max-w-2/3"
          value={level}
          disabled={!read.canChange || save.pending}
          onValueChange={(next) => save.run(next as DozoBotTrustLevel)}
          options={levels.map((value) => ({ value, label: labels[value] }))}
        />
      </label>
      {level === "trusted" && canTrust ? (
        <p className="pb-3 text-body-sm text-muted-foreground">
          <Trans>Acts without asking. Block rules still apply.</Trans>
        </p>
      ) : null}
    </>
  );
}

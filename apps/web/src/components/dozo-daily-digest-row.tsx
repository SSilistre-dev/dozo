import { Trans, useLingui } from "@lingui/react/macro";
import type { DozoDigestInput } from "@rakazo/core";
import { dozoDailyDigestSettings } from "@rakazo/core";
import { Label, OptionSelect, Switch } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { toastError } from "../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../lib/query/query";
import { SettingsRow } from "./settings/SettingsRows";

/**
 * The account's daily digest, under quiet hours in General settings: once a day, at the chosen
 * time, one bot's chat gets what happened, what is waiting and what is due. Off shows the switch
 * alone; on adds the time, and the bot when there is more than one to pick.
 */
export function DozoDailyDigestRow() {
  const { t, i18n } = useLingui();
  const switchId = useId();
  const queries = useSpaceQueries();
  const read = useQuery({
    ...queries.dozoDailyDigest.get.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const bots = useQuery(queries.bots.list.queryOptions());
  const save = useSave({
    save: (digest: DozoDigestInput, rpc) => rpc.dozoDailyDigest.set({ digest }),
    stale: [queries.dozoDailyDigest.get.key()],
    onFailed: (error) => toastError(t`Couldn't update the daily digest`, error),
  });
  const row = dozoDailyDigestSettings(read.data?.digest, bots.data, save, i18n.locale);
  if (!row) return null;
  const { digest, botOptions, minutes, label } = row;
  return (
    <div data-testid="dozo-daily-digest">
      <SettingsRow
        label={
          <Label htmlFor={switchId} className="text-body font-normal text-foreground">
            <Trans>Daily digest</Trans>
          </Label>
        }
        control={
          <Switch
            id={switchId}
            checked={digest !== null}
            disabled={read.isPending || read.isError || save.pending}
            onCheckedChange={(on) => save.run(on ? row.enable : null)}
          />
        }
      >
        {digest ? (
          <div className="mt-2 flex items-center justify-end gap-2">
            {botOptions.length > 1 ? (
              <OptionSelect
                aria-label={t`Daily digest bot`}
                value={digest.botId}
                disabled={save.pending}
                options={botOptions.map((bot) => ({ value: bot.id, label: bot.name }))}
                onValueChange={(value) => save.run({ botId: value, minute: row.minute })}
                className="w-40"
              />
            ) : null}
            <OptionSelect
              aria-label={t`Daily digest time`}
              value={digest.minute == null ? "" : String(digest.minute)}
              disabled={save.pending}
              options={[
                ...(digest.minute == null ? [{ value: "", label: "", disabled: true }] : []),
                ...minutes.map((minute) => ({ value: String(minute), label: label(minute) })),
              ]}
              onValueChange={(value) => save.run({ botId: digest.botId, minute: Number(value) })}
              className="w-28"
            />
          </div>
        ) : null}
      </SettingsRow>
    </div>
  );
}

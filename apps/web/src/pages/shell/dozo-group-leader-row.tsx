import { Trans, useLingui } from "@lingui/react/macro";
import type { Group } from "@rakazo/contracts";
import { OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { errorText } from "../../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../../lib/query/query";

const NONE = "none";

/**
 * In group settings, under Save and saved on its own: the member a message naming no one reaches
 * alone. Nothing shows until it is read; the roster signal a change sends reads it again.
 */
export function DozoGroupLeaderRow({ group }: { group: Group }) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const input = { groupId: group.id };
  const read = useQuery(queries.dozoGroupLeader.get.queryOptions({ input })).data;
  const save = useSave({
    save: (botId: string | null, rpc) => rpc.dozoGroupLeader.set({ groupId: group.id, botId }),
    stale: [queries.dozoGroupLeader.get.key({ input })],
  });
  if (!read) return null;
  const leader = save.pending ? save.input : read.botId;
  return (
    <div className="mt-6">
      <label htmlFor={id} className="block text-body text-muted-foreground">
        <Trans>Leader</Trans>
      </label>
      <OptionSelect
        id={id}
        value={leader ?? NONE}
        disabled={save.pending}
        options={[
          { value: NONE, label: t`None` },
          ...group.members.map((member) => ({ value: member.botId, label: member.name })),
        ]}
        onValueChange={(next) => save.run(next === NONE ? null : next)}
        className="mt-2"
      />
      <p className="mt-2 text-body text-muted-foreground">
        <Trans>Gets messages that mention no one</Trans>
      </p>
      {save.error ? (
        <p role="alert" className="mt-2 text-body text-destructive">
          {errorText(save.error, t`Could not save`)}
        </p>
      ) : null}
    </div>
  );
}

import { useLingui } from "@lingui/react/macro";
import type { ActionApprovalRule, DozoCommandRule } from "@rakazo/contracts";
import type {
  DozoBulkChoice,
  DozoBulkRow,
  DozoCommandChoice,
  DozoEachResult,
  DozoRuleChoice,
} from "@rakazo/core";
import {
  dozoApprovalRuleChoices,
  dozoApprovalRuleRows,
  dozoChangeApprovalRules,
  dozoChangeCommands,
  dozoCommandChoices,
  dozoCommandRows,
} from "@rakazo/core";
import type { QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import type { SaveSend } from "../lib/query/query";
import { useSave } from "../lib/query/query";
import type { SettingsTarget } from "../lib/query/settings-target";
import { DozoBulkSheet, dozoBulkAlert } from "./dozo-bulk-sheet";
import { SettingsGroup, SettingsRow } from "./settings/settings-group";

/**
 * Under the rules once there are two: Select opens them in a sheet to set several to Always allow,
 * Always ask or Blocked, or remove them, each with the same call its own menu makes.
 */
export function DozoBulkApprovalRules({
  target,
  rules,
  queryKey,
}: {
  target: SettingsTarget;
  rules: readonly ActionApprovalRule[] | null;
  queryKey: QueryKey;
}) {
  const { t } = useLingui();
  if (!rules || rules.length < 2) return null;
  const scope = target.scope;
  return (
    <BulkRules
      target={target}
      queryKey={queryKey}
      rows={dozoApprovalRuleRows(rules)}
      choices={dozoApprovalRuleChoices(rules, {
        always_allow: t`Always allow`,
        require_approval: t`Always ask`,
        deny: t`Blocked`,
        remove: t`Remove`,
      })}
      run={(choice, ids, send) =>
        dozoChangeApprovalRules(rules, ids, choice as DozoRuleChoice, {
          remove: (id) => send("approvalRules/remove", { scope, id }),
          set: (rule) => send("approvalRules/set", { scope, ...rule }),
        })
      }
    />
  );
}

/** Under the commands once there are two: Select opens them to Allow, Block or Remove several. */
export function DozoBulkCommandRules({
  rules,
  queryKey,
}: {
  rules: readonly DozoCommandRule[] | undefined;
  queryKey: QueryKey;
}) {
  const { t } = useLingui();
  if (!rules || rules.length < 2) return null;
  return (
    <BulkRules
      queryKey={queryKey}
      rows={dozoCommandRows(rules)}
      choices={dozoCommandChoices(rules, {
        allow: t`Allow`,
        block: t`Block`,
        remove: t`Remove`,
      })}
      run={(choice, ids, send) =>
        dozoChangeCommands(ids, choice as DozoCommandChoice, {
          remove: (id) => send("dozoCommandRules/remove", { id }),
          update: (id, effect) => send("dozoCommandRules/update", { id, effect }),
        })
      }
    />
  );
}

function BulkRules({
  target,
  queryKey,
  rows,
  choices,
  run,
}: {
  target?: SettingsTarget;
  queryKey: QueryKey;
  rows: DozoBulkRow[];
  choices: DozoBulkChoice[];
  run: (choice: string, ids: string[], send: SaveSend) => Promise<DozoEachResult[]>;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const save = useSave({
    target,
    save: ({ choice, ids }: { choice: string; ids: string[] }, send) => run(choice, ids, send),
    stale: [queryKey],
    onSaved: (results) => {
      setOpen(false);
      dozoBulkAlert(results);
    },
  });
  return (
    <>
      <SettingsGroup>
        <SettingsRow tinted title={t`Select`} onPress={() => setOpen(true)} />
      </SettingsGroup>
      {open ? (
        <DozoBulkSheet
          rows={rows}
          choices={choices}
          menuTitle={t`Edit`}
          busy={save.pending}
          onRun={(choice, ids) => save.run({ choice, ids })}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

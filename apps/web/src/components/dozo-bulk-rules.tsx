import { useLingui } from "@lingui/react/macro";
import type { ActionApprovalRule, DozoCommandRule, SettingsScope } from "@rakazo/contracts";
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
import { Button } from "@rakazo/ui-web";
import type { QueryKey } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../lib/query/query";
import type { RpcClient } from "../lib/query/rpc";
import { DozoBulkDialog, dozoBulkToast } from "./dozo-bulk-dialog";

/**
 * Select, beside Add rule, once there are two rules: Allow, Ask, Block or Remove several at once.
 * Each rule is saved with the same call its own control makes.
 */
export function DozoBulkApprovalRules({
  scope,
  rules,
  children,
}: {
  scope: SettingsScope;
  rules: readonly ActionApprovalRule[];
  children: ReactNode;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  return (
    <div className="flex items-center gap-2">
      {rules.length > 1 ? (
        <BulkRules
          title={t`Rules`}
          rows={dozoApprovalRuleRows(rules)}
          choices={dozoApprovalRuleChoices(rules, {
            always_allow: t`Allow`,
            require_approval: t`Ask`,
            deny: t`Block`,
            remove: t`Remove`,
          })}
          stale={[queries.approvalRules.list.key()]}
          run={(choice, ids, rpc) =>
            dozoChangeApprovalRules(rules, ids, choice as DozoRuleChoice, {
              remove: (id) => rpc.approvalRules.remove({ scope, id }),
              set: (rule) => rpc.approvalRules.set({ scope, ...rule }),
            })
          }
        />
      ) : null}
      {children}
    </div>
  );
}

/** Select, at the top of Commands once there are two: Allow, Block or Remove several at once. */
export function DozoBulkCommandRules({ rules }: { rules: readonly DozoCommandRule[] }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  if (rules.length < 2) return null;
  return (
    <BulkRules
      title={t`Commands`}
      rows={dozoCommandRows(rules)}
      choices={dozoCommandChoices(rules, {
        allow: t`Allow`,
        block: t`Block`,
        remove: t`Remove`,
      })}
      stale={[queries.dozoCommandRules.list.key()]}
      run={(choice, ids, rpc) =>
        dozoChangeCommands(ids, choice as DozoCommandChoice, {
          remove: (id) => rpc.dozoCommandRules.remove({ id }),
          update: (id, effect) => rpc.dozoCommandRules.update({ id, effect }),
        })
      }
    />
  );
}

function BulkRules({
  title,
  rows,
  choices,
  stale,
  run,
}: {
  title: string;
  rows: DozoBulkRow[];
  choices: DozoBulkChoice[];
  stale: readonly QueryKey[];
  run: (choice: string, ids: string[], rpc: RpcClient) => Promise<DozoEachResult[]>;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const save = useSave({
    save: ({ choice, ids }: { choice: string; ids: string[] }, rpc) => run(choice, ids, rpc),
    stale,
    onSaved: (results) => {
      setOpen(false);
      dozoBulkToast(results);
    },
  });
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        {t`Select`}
      </Button>
      <DozoBulkDialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        rows={rows}
        choices={choices}
        busy={save.pending}
        onRun={(choice, ids) => save.run({ choice, ids })}
      />
    </>
  );
}

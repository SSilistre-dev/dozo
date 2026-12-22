import { useLingui } from "@lingui/react/macro";
import type { ActionApprovalRule, DozoCommandRule, SettingsScope } from "@rakazo/contracts";
import {
  approvalRuleLabel,
  approvalRulePath,
  commandWordsLabel,
  dozoApprovalRuleOffers,
  dozoEach,
} from "@rakazo/core";
import { Button } from "@rakazo/ui-web";
import type { QueryKey } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../lib/query/query";
import type { RpcClient } from "../lib/query/rpc";
import type { DozoBulkChoice, DozoBulkRow } from "./dozo-bulk-dialog";
import { DozoBulkDialog, dozoBulkToast } from "./dozo-bulk-dialog";

type RuleChoice = ActionApprovalRule["effect"] | "remove";
type CommandChoice = "allow" | "block" | "remove";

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
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const offers = (choice: RuleChoice) => (ids: readonly string[]) =>
    ids.some((id) => dozoApprovalRuleOffers(byId.get(id)!, choice));
  return (
    <div className="flex items-center gap-2">
      {rules.length > 1 ? (
        <BulkRules
          title={t`Rules`}
          rows={rules.map((rule) => ({
            id: rule.id,
            label: approvalRuleLabel(rule),
            detail: approvalRulePath(rule),
          }))}
          choices={[
            { id: "always_allow", label: t`Allow`, offered: offers("always_allow") },
            { id: "require_approval", label: t`Ask`, offered: offers("require_approval") },
            { id: "deny", label: t`Block`, offered: offers("deny") },
            { id: "remove", label: t`Remove`, offered: offers("remove"), remove: true },
          ]}
          stale={[queries.approvalRules.list.key()]}
          run={(choice, ids, rpc) =>
            dozoEach(
              ids.map((id) => byId.get(id)!),
              (rule) => dozoApprovalRuleOffers(rule, choice as RuleChoice),
              (rule) =>
                choice === "remove"
                  ? rpc.approvalRules.remove({ scope, id: rule.id })
                  : choice === rule.effect || rule.matchKind === "category"
                    ? Promise.resolve()
                    : rpc.approvalRules.set({
                        scope,
                        effect: choice as ActionApprovalRule["effect"],
                        matchKind: rule.matchKind,
                        matchValue: rule.matchValue,
                      }),
            )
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
  const every = () => true;
  const any = (ids: readonly string[]) => ids.length > 0;
  return (
    <BulkRules
      title={t`Commands`}
      rows={rules.map((rule) => ({
        id: rule.id,
        label: commandWordsLabel(rule.words),
        detail: rule.botName,
      }))}
      choices={[
        // Refused while the organization has permanent approvals off.
        ...(rules.some((rule) => rule.canAllow === false)
          ? []
          : [{ id: "allow", label: t`Allow`, offered: any }]),
        { id: "block", label: t`Block`, offered: any },
        { id: "remove", label: t`Remove`, offered: any, remove: true },
      ]}
      stale={[queries.dozoCommandRules.list.key()]}
      run={(choice, ids, rpc) =>
        dozoEach(ids, every, (id) =>
          choice === "remove"
            ? rpc.dozoCommandRules.remove({ id })
            : rpc.dozoCommandRules.update({
                id,
                effect: choice as Exclude<CommandChoice, "remove">,
              }),
        )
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
  run: (choice: string, ids: string[], rpc: RpcClient) => ReturnType<typeof dozoEach>;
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

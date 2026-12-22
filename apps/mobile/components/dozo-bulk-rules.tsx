import { useLingui } from "@lingui/react/macro";
import type { ActionApprovalRule, DozoCommandRule } from "@rakazo/contracts";
import {
  approvalRuleLabel,
  approvalRulePath,
  commandWordsLabel,
  dozoApprovalRuleOffers,
  dozoEach,
} from "@rakazo/core";
import type { QueryKey } from "@tanstack/react-query";
import { useState } from "react";
import type { SaveSend } from "../lib/query/query";
import { useSave } from "../lib/query/query";
import type { SettingsTarget } from "../lib/query/settings-target";
import type { DozoBulkSheetChoice, DozoBulkSheetRow } from "./dozo-bulk-sheet";
import { DozoBulkSheet, dozoBulkAlert } from "./dozo-bulk-sheet";
import { SettingsGroup, SettingsRow } from "./settings/settings-group";

type RuleChoice = ActionApprovalRule["effect"] | "remove";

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
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const offers = (choice: RuleChoice) => (ids: readonly string[]) =>
    ids.some((id) => dozoApprovalRuleOffers(byId.get(id)!, choice));
  return (
    <BulkRules
      target={target}
      queryKey={queryKey}
      rows={rules.map((rule) => ({
        id: rule.id,
        title: approvalRuleLabel(rule),
        detail: approvalRulePath(rule),
      }))}
      choices={[
        { id: "always_allow", title: t`Always allow`, offered: offers("always_allow") },
        { id: "require_approval", title: t`Always ask`, offered: offers("require_approval") },
        { id: "deny", title: t`Blocked`, offered: offers("deny") },
        { id: "remove", title: t`Remove`, offered: offers("remove"), remove: true },
      ]}
      run={(choice, ids, send) =>
        dozoEach(
          ids.map((id) => byId.get(id)!),
          (rule) => dozoApprovalRuleOffers(rule, choice as RuleChoice),
          (rule) =>
            choice === "remove"
              ? send("approvalRules/remove", { scope, id: rule.id })
              : choice === rule.effect || rule.matchKind === "category"
                ? Promise.resolve()
                : send("approvalRules/set", {
                    scope,
                    effect: choice as ActionApprovalRule["effect"],
                    matchKind: rule.matchKind,
                    matchValue: rule.matchValue,
                  }),
        )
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
  const every = () => true;
  const any = (ids: readonly string[]) => ids.length > 0;
  return (
    <BulkRules
      queryKey={queryKey}
      rows={rules.map((rule) => ({
        id: rule.id,
        title: commandWordsLabel(rule.words),
        detail: rule.botName,
      }))}
      choices={[
        // Refused while the organization has permanent approvals off.
        ...(rules.some((rule) => rule.canAllow === false)
          ? []
          : [{ id: "allow", title: t`Allow`, offered: any }]),
        { id: "block", title: t`Block`, offered: any },
        { id: "remove", title: t`Remove`, offered: any, remove: true },
      ]}
      run={(choice, ids, send) =>
        dozoEach(ids, every, (id) =>
          choice === "remove"
            ? send("dozoCommandRules/remove", { id })
            : send("dozoCommandRules/update", { id, effect: choice as "allow" | "block" }),
        )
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
  rows: DozoBulkSheetRow[];
  choices: DozoBulkSheetChoice[];
  run: (choice: string, ids: string[], send: SaveSend) => ReturnType<typeof dozoEach>;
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

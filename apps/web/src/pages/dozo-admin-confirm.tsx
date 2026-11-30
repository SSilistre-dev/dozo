// The confirmation the admin page asks before a change that cannot be taken back.
import { Trans } from "@lingui/react/macro";
import { ConfirmDialog } from "../components/ConfirmDialog";

export type Action =
  | { suspend: string; email: string; suspended: boolean }
  | { ban: string; email: string }
  | { remove: string; email: string }
  | { banValue: string }
  | { unban: string }
  | { stop: string; email: string | null };

export function AdminConfirm({
  confirm,
  setConfirm,
  run,
}: {
  confirm: Action | null;
  setConfirm: (action: Action | null) => void;
  run: (action: Action) => void;
}) {
  return confirm && "email" in confirm ? (
    <ConfirmDialog
      title={
        "stop" in confirm ? (
          <Trans>Stop this computer?</Trans>
        ) : "ban" in confirm ? (
          <Trans>Ban {confirm.email}?</Trans>
        ) : "remove" in confirm ? (
          <Trans>Delete {confirm.email}?</Trans>
        ) : (
          <Trans>Suspend {confirm.email}?</Trans>
        )
      }
      description={
        "stop" in confirm ? (
          confirm.email
        ) : "ban" in confirm ? (
          <Trans>
            Suspends the account and refuses new sign-ups and sign-ins from its address.
          </Trans>
        ) : "remove" in confirm ? (
          <Trans>This cannot be undone.</Trans>
        ) : (
          <Trans>Signs them out, stops their bots and removes them from shared Spaces.</Trans>
        )
      }
      confirmLabel={
        "stop" in confirm ? (
          <Trans>Stop</Trans>
        ) : "ban" in confirm ? (
          <Trans>Ban</Trans>
        ) : "remove" in confirm ? (
          <Trans>Delete</Trans>
        ) : (
          <Trans>Suspend</Trans>
        )
      }
      onCancel={() => setConfirm(null)}
      onConfirm={() => {
        setConfirm(null);
        run(confirm);
      }}
    />
  ) : null;
}

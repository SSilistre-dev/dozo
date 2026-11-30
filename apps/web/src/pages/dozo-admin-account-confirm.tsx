// The dialogs that confirm a change to a member's account.
import { Trans, useLingui } from "@lingui/react/macro";
import { Input } from "@rakazo/ui-web";
import { ConfirmDialog } from "../components/ConfirmDialog";

export type Change =
  | { kind: "rename"; name: string }
  | { kind: "suspend"; suspended: boolean }
  | { kind: "sessions" }
  | { kind: "delete" };

export type Confirm = "rename" | "suspend" | "sessions" | "delete";

export function DozoAdminAccountConfirm({
  confirm,
  user,
  name,
  onName,
  busy,
  onCancel,
  onRun,
}: {
  confirm: Confirm | null;
  user: { email: string };
  name: string;
  onName: (name: string) => void;
  busy: boolean;
  onCancel: () => void;
  onRun: (change: Change) => void;
}) {
  const { t } = useLingui();
  return confirm === "rename" ? (
    <ConfirmDialog
      variant="default"
      title={<Trans>Rename {user.email}</Trans>}
      confirmLabel={<Trans>Save</Trans>}
      busy={busy}
      confirmDisabled={!name.trim()}
      onCancel={onCancel}
      onConfirm={() => onRun({ kind: "rename", name: name.trim() })}
    >
      <Input
        aria-label={t`Name`}
        value={name}
        maxLength={100}
        onChange={(event) => onName(event.target.value)}
      />
    </ConfirmDialog>
  ) : confirm ? (
    <ConfirmDialog
      title={
        confirm === "sessions" ? (
          <Trans>Sign {user.email} out everywhere?</Trans>
        ) : confirm === "delete" ? (
          <Trans>Delete {user.email}?</Trans>
        ) : (
          <Trans>Suspend {user.email}?</Trans>
        )
      }
      description={
        confirm === "sessions" ? (
          <Trans>Ends every sign-in and disconnects their computers. They can sign in again.</Trans>
        ) : confirm === "delete" ? (
          <Trans>This cannot be undone.</Trans>
        ) : (
          <Trans>Signs them out, stops their bots and removes them from shared Spaces.</Trans>
        )
      }
      confirmLabel={
        confirm === "sessions" ? (
          <Trans>Sign out</Trans>
        ) : confirm === "delete" ? (
          <Trans>Delete</Trans>
        ) : (
          <Trans>Suspend</Trans>
        )
      }
      busy={busy}
      onCancel={onCancel}
      onConfirm={() =>
        onRun(confirm === "suspend" ? { kind: "suspend", suspended: true } : { kind: confirm })
      }
    />
  ) : null;
}

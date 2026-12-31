import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

const ACTION_LABELS = new Map<string, MessageDescriptor>([
  ["tool.call", msg`Used a tool`],
  ["credential.used", msg`Used a vault item`],
  ["credential.created", msg`Added a credential`],
  ["credential.changed", msg`Changed a credential`],
  ["credential.deleted", msg`Removed a credential`],
  ["credential.revealed", msg`Revealed a credential`],
  ["approval.decided", msg`Answered an approval`],
  ["approval.auto_reviewed", msg`Reviewed automatically`],
  ["approval.policy.changed", msg`Changed approvals`],
  ["auth.sign_in", msg`Signed in`],
  ["auth.sign_out", msg`Signed out`],
  ["auth.password.changed", msg`Changed the password`],
  ["auth.session.revoked", msg`Ended a session`],
  ["audit_log.exported", msg`Exported the activity log`],
]);

/** Families named once for all their actions. */
const ACTION_FAMILY_LABELS: [prefix: string, label: MessageDescriptor][] = [
  ["auth.passkey.", msg`Changed passkeys`],
  ["device.", msg`Changed devices`],
  ["space.", msg`Changed a space`],
];

/** The words for an action, or null for one this list does not know (it shows its stable name). */
export function dozoActivityAction(action: string): MessageDescriptor | null {
  return (
    ACTION_LABELS.get(action) ??
    ACTION_FAMILY_LABELS.find(([prefix]) => action.startsWith(prefix))?.[1] ??
    null
  );
}

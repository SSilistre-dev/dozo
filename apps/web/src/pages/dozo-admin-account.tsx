import { Trans, useLingui } from "@lingui/react/macro";
import { formatFileSize } from "@rakazo/core";
import { Badge, Button, buttonVariants, SectionHeading } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { errorText, toastError } from "../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../lib/query/query";
import type { Change, Confirm } from "./dozo-admin-account-confirm";
import { DozoAdminAccountConfirm } from "./dozo-admin-account-confirm";
import { DozoAdminAccountLists } from "./dozo-admin-account-lists";
import { DozoPlanAction } from "./dozo-admin-plan";

/** One member in full at `/admin/users/<id>`, with what an admin can do to the account. */
export function DozoAdminAccount({ ownId }: { ownId: string }) {
  const { userId = "" } = useParams();
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const navigate = useNavigate();
  // Read once, and again whenever the window comes back: nothing here is polled.
  const account = useQuery({
    ...queries.dozoAdmin.user.queryOptions({ input: { userId } }),
    refetchOnWindowFocus: "always",
  });
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [name, setName] = useState("");
  const change = useSave({
    save: async (input: Change, rpc) => {
      if (input.kind === "rename") await rpc.dozoAdmin.rename({ userId, name: input.name });
      else if (input.kind === "sessions") await rpc.dozoAdmin.endSessions({ userId });
      else if (input.kind === "delete") await rpc.dozoAdmin.deleteUser({ userId });
      else await rpc.dozoAdmin.setSuspended({ userId, suspended: input.suspended });
    },
    // A deleted account is not read again: the page leaves it.
    stale: (input) =>
      input.kind === "delete"
        ? [queries.dozoAdmin.users.key()]
        : [queries.dozoAdmin.user.key(), queries.dozoAdmin.users.key()],
    onSaved: (_saved, input) => {
      setConfirm(null);
      if (input.kind === "delete") navigate("/admin", { replace: true });
    },
    onFailed: (error) => toastError(t`Could not change the account`, error),
  });
  /** The subscription's state in words; one this page does not know reads as inactive. */
  const subscriptionStatus = (status: string) => {
    switch (status) {
      case "trialing":
        return t`Subscription on trial`;
      case "active":
        return t`Subscription active`;
      case "past_due":
        return t`Subscription payment due`;
      case "canceled":
        return t`Subscription cancelled`;
      default:
        return t`Subscription inactive`;
    }
  };
  const date = (value: string) =>
    new Date(value).toLocaleDateString(i18n.locale, { dateStyle: "medium" });

  const back = (
    <Link
      to="/admin"
      className={buttonVariants({ variant: "ghost", size: "sm" })}
      aria-label={t`Members`}
    >
      <ChevronLeft />
      <Trans>Members</Trans>
    </Link>
  );
  if (account.isPending) return back;
  if (account.isError)
    return (
      <>
        {back}
        <div role="alert" className="flex items-center gap-3 text-body text-destructive">
          {errorText(account.error, t`Couldn't load the account`)}
          <Button variant="outline" size="sm" onClick={() => void account.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </div>
      </>
    );

  const user = account.data;
  const own = user.id === ownId;
  const { billing, storage } = user;
  const joined = date(user.createdAt);
  const dates = [
    billing?.status ? subscriptionStatus(billing.status) : null,
    billing?.trialEndsAt ? t`Trial ends ${date(billing.trialEndsAt)}` : null,
    billing?.currentPeriodEndsAt
      ? billing.cancelAtPeriodEnd
        ? t`Ends ${date(billing.currentPeriodEndsAt)}`
        : t`Renews ${date(billing.currentPeriodEndsAt)}`
      : null,
    user.freeUntil ? t`Free period until ${date(user.freeUntil)}` : null,
    user.plan.grantedUntil ? t`Granted until ${date(user.plan.grantedUntil)}` : null,
  ].filter((value): value is string => value !== null);

  return (
    <>
      {back}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 truncate text-heading font-medium">{user.name}</h2>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setName(user.name);
              setConfirm("rename");
            }}
          >
            <Trans>Rename</Trans>
          </Button>
          {user.banned ? (
            <Badge variant="outline">
              <Trans>Banned</Trans>
            </Badge>
          ) : user.suspended ? (
            <Badge variant="outline">
              <Trans>Suspended</Trans>
            </Badge>
          ) : null}
        </div>
        <p
          data-testid="admin-account-identity"
          className="flex flex-wrap gap-x-3 text-body-sm text-muted-foreground"
        >
          <span>{user.email}</span>
          <span>{user.emailVerified ? t`Email verified` : t`Email not verified`}</span>
          <span>{t`Joined ${joined}`}</span>
        </p>
        {own ? null : (
          <div className="flex flex-wrap gap-1">
            {user.suspended ? (
              <Button
                variant="outline"
                size="sm"
                disabled={change.pending}
                onClick={() => change.run({ kind: "suspend", suspended: false })}
              >
                <Trans>Restore</Trans>
              </Button>
            ) : user.admin ? null : (
              <Button
                variant="outline"
                size="sm"
                disabled={change.pending}
                onClick={() => setConfirm("suspend")}
              >
                <Trans>Suspend</Trans>
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={change.pending}
              onClick={() => setConfirm("sessions")}
            >
              <Trans>Sign out everywhere</Trans>
            </Button>
            {user.admin ? null : (
              <Button
                variant="outline"
                size="sm"
                disabled={change.pending}
                onClick={() => setConfirm("delete")}
              >
                <Trans>Delete</Trans>
              </Button>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <SectionHeading>
          <Trans>Plan</Trans>
        </SectionHeading>
        <div className="flex flex-wrap items-center gap-3">
          <DozoPlanAction user={user} />
        </div>
        {dates.length > 0 ? (
          <p
            data-testid="admin-account-dates"
            className="flex flex-wrap gap-x-3 text-body-sm text-muted-foreground"
          >
            {dates.map((value) => (
              <span key={value}>{value}</span>
            ))}
          </p>
        ) : null}
        {storage ? (
          <p data-testid="admin-account-storage" className="text-body-sm text-muted-foreground">
            <Trans>
              {formatFileSize(storage.usedBytes)} of {formatFileSize(storage.limitBytes)} used
            </Trans>
          </p>
        ) : null}
      </section>

      <DozoAdminAccountLists user={user} date={date} />

      <DozoAdminAccountConfirm
        confirm={confirm}
        user={user}
        name={name}
        onName={setName}
        busy={change.pending}
        onCancel={() => setConfirm(null)}
        onRun={change.run}
      />
    </>
  );
}

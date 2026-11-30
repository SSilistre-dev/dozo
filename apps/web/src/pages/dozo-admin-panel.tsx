// The admin page's own section: how the deployment stands, its computers, its members and its bans.
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { ByokTier, DozoAdminUsersSort } from "@rakazo/contracts";
import { Button, Input, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { errorText, toastError } from "../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../lib/query/query";
import type { Action } from "./dozo-admin-confirm";
import { AdminConfirm } from "./dozo-admin-confirm";
import { Row, Rows } from "./dozo-admin-rows";
import type { Status } from "./dozo-admin-users";
import { AdminUsers } from "./dozo-admin-users";

export function Loading() {
  const { t } = useLingui();
  return (
    <div className="grid place-items-center py-10">
      <Spinner className="size-5 text-muted-foreground" aria-label={t`Loading…`} />
    </div>
  );
}

/** One decimal, none when it is a whole number. */
const gb = (value: number) => String(Math.round(value * 10) / 10);

export function AdminPanel({ ownId }: { ownId: string }) {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const [sort, setSort] = useState<DozoAdminUsersSort>("newest");
  const [plan, setPlan] = useState<ByokTier | "">("");
  const [status, setStatus] = useState<Status | "">("");
  const filtered = Boolean(query || plan || status);
  // Read once, and again whenever the window comes back: nothing here is polled.
  const users = useInfiniteQuery(
    queries.dozoAdmin.users.infiniteOptions({
      input: (cursor: string | null) => ({
        ...(query ? { query } : {}),
        ...(cursor ? { cursor } : {}),
        ...(sort === "newest" ? {} : { sort }),
        ...(plan ? { plan } : {}),
        ...(status ? { status } : {}),
      }),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.nextCursor,
      placeholderData: (previous) => previous,
      refetchOnWindowFocus: "always",
    }),
  );
  const computers = useQuery({
    ...queries.dozoAdmin.computers.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const bans = useQuery({
    ...queries.dozoAdmin.bans.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const [banValue, setBanValue] = useState("");
  const [confirm, setConfirm] = useState<Action | null>(null);
  const change = useSave({
    save: async (input: Action, rpc) => {
      if ("stop" in input) await rpc.dozoAdmin.stopComputer({ computerId: input.stop });
      else if ("ban" in input) await rpc.dozoAdmin.ban({ userId: input.ban });
      else if ("remove" in input) await rpc.dozoAdmin.deleteUser({ userId: input.remove });
      else if ("unban" in input) await rpc.dozoAdmin.unban({ value: input.unban });
      else if ("banValue" in input) {
        await rpc.dozoAdmin.ban({ value: input.banValue });
        setBanValue("");
      } else
        await rpc.dozoAdmin.setSuspended({ userId: input.suspend, suspended: input.suspended });
    },
    stale: [
      queries.dozoAdmin.users.key(),
      queries.dozoAdmin.computers.key(),
      queries.dozoAdmin.bans.key(),
    ],
    onFailed: (error, input) =>
      toastError(
        "stop" in input ? t`Could not stop the computer` : t`Could not change the account`,
        error,
      ),
  });
  const date = (value: string) =>
    new Date(value).toLocaleDateString(i18n.locale, { dateStyle: "medium" });
  const joined = (value: string) => {
    const day = date(value);
    return t`Joined ${day}`;
  };
  const lastSeen = (value: string) => {
    const day = date(value);
    return t`Last seen ${day}`;
  };
  const since = (value: string) => {
    const time = new Date(value).toLocaleString(i18n.locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return t`Since ${time}`;
  };

  if (users.isPending || computers.isPending || bans.isPending) return <Loading />;
  if (users.isError || computers.isError || bans.isError)
    return (
      <div role="alert" className="flex items-center gap-3 text-body text-destructive">
        {errorText(users.error ?? computers.error ?? bans.error, t`Couldn't load the admin page`)}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void users.refetch();
            void computers.refetch();
            void bans.refetch();
          }}
        >
          <Trans>Retry</Trans>
        </Button>
      </div>
    );

  const first = users.data.pages[0];
  const list = users.data.pages.flatMap((page) => page.users);
  const usedGb = gb(computers.data.memory?.usedGb ?? 0);
  const totalGb = gb(computers.data.memory?.totalGb ?? 0);
  return (
    <>
      <p data-testid="admin-status" className="flex flex-wrap gap-x-4 text-body-sm">
        <span>
          {first?.signupsOpen ? <Trans>Sign-up open</Trans> : <Trans>Sign-up closed</Trans>}
        </span>
        <span className="text-muted-foreground">
          <Plural value={first?.total ?? 0} one="# user" other="# users" />
        </span>
        {filtered ? (
          <span data-testid="admin-matching" className="text-muted-foreground">
            <Plural value={first?.matching ?? 0} one="# match" other="# matches" />
          </span>
        ) : null}
        <span className="text-muted-foreground">
          <Plural
            value={computers.data.total}
            one="# computer running"
            other="# computers running"
          />
        </span>
        {computers.data.memory ? (
          <span className="text-muted-foreground">
            <Trans>
              {usedGb} of {totalGb} GB
            </Trans>
          </span>
        ) : null}
      </p>

      {computers.data.computers.length > 0 ? (
        <section className="space-y-3">
          <SectionHeading>
            <Trans>Computers</Trans>
          </SectionHeading>
          <Rows testId="admin-computers">
            {computers.data.computers.map((computer) => (
              <Row
                key={computer.id}
                label={computer.email ?? computer.id}
                title={computer.email ?? "—"}
                details={
                  <>
                    <span className="truncate">{computer.bots.join(", ")}</span>
                    {computer.runningSince ? <span>{since(computer.runningSince)}</span> : null}
                  </>
                }
              >
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={change.pending}
                  onClick={() => setConfirm({ stop: computer.id, email: computer.email })}
                >
                  <Trans>Stop</Trans>
                </Button>
              </Row>
            ))}
          </Rows>
        </section>
      ) : null}

      <AdminUsers
        ownId={ownId}
        list={list}
        search={search}
        setSearch={setSearch}
        plan={plan}
        setPlan={setPlan}
        status={status}
        setStatus={setStatus}
        sort={sort}
        setSort={setSort}
        hasNextPage={users.hasNextPage}
        isFetchingNextPage={users.isFetchingNextPage}
        fetchNextPage={users.fetchNextPage}
        pending={change.pending}
        run={change.run}
        setConfirm={setConfirm}
        joined={joined}
        lastSeen={lastSeen}
      />

      <section className="space-y-3">
        <SectionHeading>
          <Trans>Banned</Trans>
        </SectionHeading>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (banValue.trim()) change.run({ banValue: banValue.trim() });
          }}
        >
          <Input
            value={banValue}
            onChange={(event) => setBanValue(event.target.value)}
            aria-label={t`Email or domain`}
            placeholder={t`Email or domain`}
            autoComplete="off"
            maxLength={254}
          />
          <Button type="submit" variant="outline" disabled={change.pending || !banValue.trim()}>
            <Trans>Ban</Trans>
          </Button>
        </form>
        {bans.data.bans.length > 0 ? (
          <Rows testId="admin-bans">
            {bans.data.bans.map((ban) => (
              <Row
                key={ban.value}
                label={ban.value}
                title={ban.value}
                details={<span>{date(ban.createdAt)}</span>}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={change.pending}
                  onClick={() => change.run({ unban: ban.value })}
                >
                  <Trans>Remove</Trans>
                </Button>
              </Row>
            ))}
          </Rows>
        ) : null}
      </section>

      <AdminConfirm confirm={confirm} setConfirm={setConfirm} run={change.run} />
    </>
  );
}

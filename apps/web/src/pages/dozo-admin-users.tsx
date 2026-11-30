// The users section of the admin page: filters, the list and what can be done to each member.
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { ByokTier, DozoAdminUser, DozoAdminUsersSort } from "@rakazo/contracts";
import { BYOK_TIERS } from "@rakazo/contracts";
import { Badge, Button, ListSearchInput, OptionSelect, SectionHeading } from "@rakazo/ui-web";
import { Link } from "react-router-dom";
import type { Action } from "./dozo-admin-confirm";
import { DozoPlanAction } from "./dozo-admin-plan";
import { Row, Rows } from "./dozo-admin-rows";

const SORTS: readonly DozoAdminUsersSort[] = ["newest", "oldest", "email"];
const PLANS: readonly ByokTier[] = ["standard", "pro", "max"];
export type Status = "active" | "suspended";

export function AdminUsers({
  ownId,
  list,
  search,
  setSearch,
  plan,
  setPlan,
  status,
  setStatus,
  sort,
  setSort,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
  pending,
  run,
  setConfirm,
  joined,
  lastSeen,
}: {
  ownId: string;
  list: DozoAdminUser[];
  search: string;
  setSearch: (search: string) => void;
  plan: ByokTier | "";
  setPlan: (plan: ByokTier | "") => void;
  status: Status | "";
  setStatus: (status: Status | "") => void;
  sort: DozoAdminUsersSort;
  setSort: (sort: DozoAdminUsersSort) => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
  pending: boolean;
  run: (action: Action) => void;
  setConfirm: (action: Action) => void;
  joined: (value: string) => string;
  lastSeen: (value: string) => string;
}) {
  const { t } = useLingui();
  return (
    <section className="space-y-3">
      <SectionHeading>
        <Trans>Users</Trans>
      </SectionHeading>
      <ListSearchInput
        query={search}
        setQuery={setSearch}
        label={t`Search by email`}
        placeholder={t`Search by email`}
      />
      <div className="flex flex-wrap gap-2">
        <OptionSelect<ByokTier | "">
          aria-label={t`Plan`}
          value={plan}
          options={[
            { value: "", label: t`All plans` },
            ...PLANS.map((tier) => ({ value: tier, label: BYOK_TIERS[tier].name })),
          ]}
          onValueChange={(value) => setPlan(value)}
        />
        <OptionSelect<Status | "">
          aria-label={t`Status`}
          value={status}
          options={[
            { value: "", label: t`Any status` },
            { value: "active", label: t`Active` },
            { value: "suspended", label: t`Suspended` },
          ]}
          onValueChange={(value) => setStatus(value)}
        />
        <OptionSelect<DozoAdminUsersSort>
          aria-label={t`Sort`}
          value={sort}
          options={SORTS.map((value) => ({
            value,
            label: {
              newest: t`Newest first`,
              oldest: t`Oldest first`,
              email: t`By email`,
            }[value],
          }))}
          onValueChange={(value) => setSort(value)}
        />
      </div>
      <Rows testId="admin-users">
        {list.map((user) => (
          <Row
            key={user.id}
            label={user.email}
            title={
              <Link to={`/admin/users/${user.id}`} className="hover:underline">
                {user.email}
              </Link>
            }
            details={
              <>
                <span className="truncate">{user.name}</span>
                <span>{joined(user.createdAt)}</span>
                {user.lastSeenAt ? <span>{lastSeen(user.lastSeenAt)}</span> : null}
                <span>
                  <Plural value={user.bots} one="# bot" other="# bots" />
                </span>
                {user.runningComputers > 0 ? (
                  <span>
                    <Plural value={user.runningComputers} one="# computer" other="# computers" />
                  </span>
                ) : null}
              </>
            }
          >
            <DozoPlanAction user={user} />
            {user.banned ? (
              <Badge variant="outline">
                <Trans>Banned</Trans>
              </Badge>
            ) : user.suspended ? (
              <Badge variant="outline">
                <Trans>Suspended</Trans>
              </Badge>
            ) : null}
            {user.id === ownId ? null : (
              <>
                {user.suspended ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => run({ suspend: user.id, email: user.email, suspended: false })}
                  >
                    <Trans>Restore</Trans>
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      setConfirm({ suspend: user.id, email: user.email, suspended: true })
                    }
                  >
                    <Trans>Suspend</Trans>
                  </Button>
                )}
                {user.banned ? null : (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => setConfirm({ ban: user.id, email: user.email })}
                  >
                    <Trans>Ban</Trans>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => setConfirm({ remove: user.id, email: user.email })}
                >
                  <Trans>Delete</Trans>
                </Button>
              </>
            )}
          </Row>
        ))}
      </Rows>
      {hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={isFetchingNextPage}
          onClick={() => void fetchNextPage()}
        >
          <Trans>Load more</Trans>
        </Button>
      ) : null}
    </section>
  );
}

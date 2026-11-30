// The lists on a member's page: their Spaces, bots, computers and sessions.
import { Trans, useLingui } from "@lingui/react/macro";
import type { DozoAdminAccount } from "@rakazo/contracts";
import { SectionHeading } from "@rakazo/ui-web";
import { Row, Rows } from "./dozo-admin-rows";

export function DozoAdminAccountLists({
  user,
  date,
}: {
  user: DozoAdminAccount;
  date: (value: string) => string;
}) {
  const { t } = useLingui();
  return (
    <>
      {user.spaces.length > 0 ? (
        <section className="space-y-3">
          <SectionHeading>
            <Trans>Spaces</Trans>
          </SectionHeading>
          <Rows testId="admin-account-spaces">
            {user.spaces.map((space) => (
              <Row
                key={space.id}
                label={space.name}
                title={space.name}
                details={space.owned ? <span>{t`Own`}</span> : <span>{t`Invited`}</span>}
              />
            ))}
          </Rows>
        </section>
      ) : null}

      {user.bots.length > 0 ? (
        <section className="space-y-3">
          <SectionHeading>
            <Trans>Bots</Trans>
          </SectionHeading>
          <Rows testId="admin-account-bots">
            {user.bots.map((bot) => (
              <Row key={bot.id} label={bot.name} title={bot.name} details={null} />
            ))}
          </Rows>
        </section>
      ) : null}

      {user.computers.length > 0 ? (
        <section className="space-y-3">
          <SectionHeading>
            <Trans>Computers</Trans>
          </SectionHeading>
          <Rows testId="admin-account-computers">
            {user.computers.map((computer) => {
              const title = computer.bots.join(", ") || computer.id;
              return (
                <Row
                  key={computer.id}
                  label={title}
                  title={title}
                  details={
                    <>
                      <span>
                        {computer.running
                          ? computer.runningSince
                            ? t`Running since ${date(computer.runningSince)}`
                            : t`Running`
                          : t`Stopped`}
                      </span>
                      {computer.ownMachine ? <span>{t`On their own machine`}</span> : null}
                    </>
                  }
                />
              );
            })}
          </Rows>
        </section>
      ) : null}

      {user.sessions.length > 0 ? (
        <section className="space-y-3">
          <SectionHeading>
            <Trans>Sessions</Trans>
          </SectionHeading>
          <Rows testId="admin-account-sessions">
            {user.sessions.map((session) => {
              const title = session.userAgent ?? t`Unknown device`;
              return (
                <Row
                  key={session.id}
                  label={title}
                  title={title}
                  details={
                    <>
                      <span>{t`Last used ${date(session.lastUsedAt)}`}</span>
                      <span>{t`Signed in ${date(session.createdAt)}`}</span>
                    </>
                  }
                />
              );
            })}
          </Rows>
        </section>
      ) : null}
    </>
  );
}

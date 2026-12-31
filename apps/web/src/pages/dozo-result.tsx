import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { LinkResult, OnwardLink } from "./dozo-email-link";

/**
 * The end of a flow that left the app: the sign-in column's logo, heading and one onward button.
 * Callback, failure and "not available" pages share it so a visitor always sees the same frame
 * and exactly one next step.
 */
export function ResultPage({
  title,
  detail,
  to,
  children,
}: {
  title: ReactNode;
  detail?: string | null;
  to: string;
  children: ReactNode;
}) {
  return (
    <LinkResult title={title} detail={detail}>
      <OnwardLink to={to} primary>
        {children}
      </OnwardLink>
    </LinkResult>
  );
}

/** Where a popup or tab rests after an outside flow (sign-in, OAuth) hands control back. */
export function CallbackResult({ checkout = null }: { checkout?: string | null }) {
  const { t } = useLingui();
  // A checkout opened from the desktop app ends here, in the browser, so it says how it went.
  const ended =
    checkout === "success" ? (
      <Trans>Checkout complete</Trans>
    ) : checkout ? (
      <Trans>Checkout canceled</Trans>
    ) : null;
  return (
    <ResultPage
      title={ended ?? <Trans>You can close this window.</Trans>}
      detail={ended ? t`You can close this window.` : null}
      to="/"
    >
      <Trans>Return to Dozo</Trans>
    </ResultPage>
  );
}

/** A link that leads nowhere: shared page turned off or deleted. */
export function PageUnavailable() {
  const { t } = useLingui();
  return (
    <ResultPage
      title={<Trans>This page isn't available</Trans>}
      detail={t`The owner may have turned off its link or deleted it.`}
      to="/"
    >
      <Trans>Open Dozo</Trans>
    </ResultPage>
  );
}

/** A provider's callback page when the connection did not complete: back to the settings it belongs to. */
export function ConnectionFailed({ settings }: { settings: string }) {
  return (
    <ResultPage title={<Trans>Could not connect</Trans>} to={`/app?settings=${settings}`}>
      <Trans>Return to Dozo</Trans>
    </ResultPage>
  );
}

/** The MCP OAuth page: its state as the heading, what went wrong under it, one way on. */
export function McpOAuthResult({
  error,
  done,
  children,
}: {
  error: string | null;
  done: boolean;
  children?: ReactNode;
}) {
  return (
    <LinkResult
      title={
        done ? (
          <Trans>Connected</Trans>
        ) : error ? (
          <Trans>OAuth connection failed</Trans>
        ) : (
          <Trans>Finishing MCP connection…</Trans>
        )
      }
      detail={error}
    >
      {children ?? (
        <OnwardLink to="/app" primary>
          <Trans>Return to Dozo</Trans>
        </OnwardLink>
      )}
    </LinkResult>
  );
}

import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { authClient } from "../lib/auth/auth";
import { getActiveUiLocale } from "../lib/locale/i18n";
import type { UiLocale } from "../lib/locale/ui-locale";
import { PasswordResetPage as UpstreamPasswordResetPage } from "./auth/Auth";
import { AuthLocaleSelect } from "./dozo-auth-locale";
import { ExpiredLink } from "./dozo-email-link-expired";
import { LinkResult, OnwardLink } from "./dozo-email-link-layout";

export { LinkResult, OnwardLink } from "./dozo-email-link-layout";

/**
 * Where an emailed link lands once the server has checked it. The verification link comes back
 * to `/verify-email` with `v`, a mark the server signed for the account, and, when it did not
 * verify, the auth library's `error` code; a broken password reset link comes back to
 * `/reset-password` with `error`. Each outcome gets one short screen. The parameters leave the
 * address bar at once and move into the history entry, so a reload shows the same screen.
 *
 * "Verified" is said only when the server confirms it: for the account the mark names
 * (`/api/auth/dozo/email-link`, packages/auth/src/dozo-email-link.ts), or for the signed-in
 * account. An address with no error and nothing the server confirms gets a neutral screen, so a
 * hand-made link cannot claim a verification. No address travels in a URL: the form is filled
 * from the server's answer and handed to sign-in in the history entry.
 */
type LinkOutcome = "verified" | "expired" | "invalid" | "unknown" | "neutral";

/** Every code the verify-email endpoint redirects with, and the screen it gets. */
export function errorOutcome(error: string): Exclude<LinkOutcome, "verified" | "neutral"> {
  switch (error) {
    case "TOKEN_EXPIRED":
      return "expired";
    case "INVALID_TOKEN":
    case "USER_NOT_FOUND":
    case "INVALID_USER":
      return "invalid";
    default:
      return "unknown";
  }
}

type LinkState = { error: string | null; mark: string };
type MarkAnswer = { verified: boolean; email: string | null };

/** The link's parameters, taken out of the address once and kept in the history entry. */
function useLinkState(): LinkState | null {
  const [params] = useSearchParams();
  const { pathname, state: stored } = useLocation();
  const navigate = useNavigate();
  const fromParams = params.has("error") || params.has("v");
  const error = params.get("error");
  const mark = params.get("v") ?? "";
  useEffect(() => {
    if (fromParams) navigate(pathname, { replace: true, state: { error, mark } });
  }, [fromParams, error, mark, pathname, navigate]);
  if (fromParams) return { error, mark };
  const kept = stored as Partial<LinkState> | null;
  return kept && "error" in kept ? { error: kept.error ?? null, mark: kept.mark ?? "" } : null;
}

async function readMark(mark: string): Promise<MarkAnswer> {
  const response = await fetch(`/api/auth/dozo/email-link?v=${encodeURIComponent(mark)}`);
  if (!response.ok) throw new Error(`email link answered ${response.status}`);
  return (await response.json()) as MarkAnswer;
}

export function VerifyEmailPage() {
  const state = useLinkState();
  const session = authClient.useSession();
  const mark = state?.mark ?? "";
  const answer = useQuery({
    queryKey: ["dozo-email-link", mark],
    queryFn: () => readMark(mark),
    enabled: Boolean(mark),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (!state) return <Navigate to="/" replace />;
  // The buttons depend on who is signed in and what the server says; wait instead of flashing.
  if (session.isPending || answer.isLoading) return <div className="h-full bg-background" />;
  const user = session.data?.user ?? null;
  const confirmed = answer.data?.verified === true || user?.emailVerified === true;
  const outcome: LinkOutcome = state.error
    ? errorOutcome(state.error)
    : confirmed
      ? "verified"
      : "neutral";
  return (
    <VerifyEmailResult
      outcome={outcome}
      email={answer.data?.email ?? ""}
      signedInEmail={user?.email ?? null}
    />
  );
}

function VerifyEmailResult({
  outcome,
  email,
  signedInEmail,
}: {
  outcome: LinkOutcome;
  email: string;
  signedInEmail: string | null;
}) {
  const signedIn = signedInEmail !== null;
  // Onward: into the app when signed in, else to sign-in with the address filled in. Signed out,
  // the button says where it goes, also after "verified".
  const onward = (primary: boolean) =>
    signedIn ? (
      <OnwardLink to="/app" primary={primary}>
        <Trans>Continue</Trans>
      </OnwardLink>
    ) : (
      <OnwardLink to="/sign-in/email" state={email ? { email } : undefined} primary={primary}>
        <Trans>Sign in</Trans>
      </OnwardLink>
    );
  if (outcome === "expired") {
    return (
      <ExpiredLink email={signedInEmail ?? email} signedIn={signedIn} onward={onward(false)} />
    );
  }
  const title =
    outcome === "verified" ? (
      <Trans>Email verified</Trans>
    ) : outcome === "invalid" ? (
      <Trans>This link is no longer valid</Trans>
    ) : outcome === "unknown" ? (
      <Trans>Could not open this link</Trans>
    ) : signedIn ? (
      <Trans>Continue to Dozo</Trans>
    ) : (
      <Trans>Sign in to continue</Trans>
    );
  const openApp = (outcome === "verified" || outcome === "neutral") && onPhone();
  return (
    <LinkResult title={title} address={outcome === "verified" ? email || signedInEmail : null}>
      {onward(true)}
      {openApp ? (
        <div className="mt-6">
          {/* The app's own scheme (apps/mobile `scheme`): the mail opened in the phone's browser. */}
          <a href="dozo://" className="font-medium">
            <Trans>Open Dozo</Trans>
          </a>
        </div>
      ) : null}
    </LinkResult>
  );
}

/** A mailed link opens in the phone's browser, which cannot hand the person back to the app. */
const onPhone = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

/**
 * Upstream's reset page for a link that still holds a token. A broken one (the server found it
 * invalid or expired, which it does not tell apart, or it has no token) gets the same screen as a
 * verification link that no longer works, with the way to ask for a new one.
 */
export function PasswordResetPage() {
  const [params] = useSearchParams();
  const state = useLinkState();
  const [locale, setLocale] = useState<UiLocale>(getActiveUiLocale);
  if (!state && params.get("token"))
    return (
      <>
        <UpstreamPasswordResetPage />
        <AuthLocaleSelect locale={locale} onChange={setLocale} />
      </>
    );
  return (
    <LinkResult title={<Trans>This link is no longer valid</Trans>}>
      <OnwardLink to="/forgot-password" primary>
        <Trans>Request a new link</Trans>
      </OnwardLink>
      <div className="mt-6">
        <OnwardLink to="/sign-in">
          <Trans>Back to sign in</Trans>
        </OnwardLink>
      </div>
    </LinkResult>
  );
}

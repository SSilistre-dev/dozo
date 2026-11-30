// The screen for an expired verification link, with a way to ask for a new one.
import { Trans, useLingui } from "@lingui/react/macro";
import { authErrorText } from "@rakazo/i18n/user-error";
import { Button, Input, Label } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { authClient } from "../lib/auth/auth";
import { fetchAuthCapabilities } from "../lib/auth/auth-capabilities";
import { useSave } from "../lib/query/query";
import { submitClass } from "./auth/Auth";
import { LinkResult } from "./dozo-email-link-layout";

/** An error from the auth client, kept with its code so the shared copy can name it. */
class AuthCallError extends Error {
  constructor(readonly body: { code?: string; status?: number; message?: string }) {
    super(body.message ?? body.code ?? "auth call failed");
  }
}

export function ExpiredLink({
  email: initialEmail,
  signedIn,
  onward,
}: {
  email: string;
  signedIn: boolean;
  onward: ReactNode;
}) {
  const { t } = useLingui();
  const [email, setEmail] = useState(initialEmail);
  const [sentTo, setSentTo] = useState<string | null>(null);
  // Only a server that sends mail can send a new link; a failed read shows no button.
  const capabilities = useQuery({
    queryKey: ["auth-capabilities"],
    queryFn: fetchAuthCapabilities,
  });
  const send = useSave<string>({
    save: async (address) => {
      const result = await authClient.sendVerificationEmail({ email: address });
      if (result.error) throw new AuthCallError(result.error);
    },
    onSaved: (_saved, address) => setSentTo(address),
  });
  const failure = send.error
    ? authErrorText(
        send.error instanceof AuthCallError ? send.error.body : send.error,
        t`Could not send the link`,
      )
    : null;

  return (
    <LinkResult
      title={<Trans>This link has expired</Trans>}
      onSubmit={(event) => {
        event.preventDefault();
        const address = email.trim();
        if (address) send.run(address);
      }}
    >
      {sentTo ? (
        <Sent to={sentTo} />
      ) : capabilities.data?.emailCode === true ? (
        <>
          {signedIn ? null : (
            <div className="w-full">
              <Label htmlFor="email" className="text-muted-foreground">
                <Trans>Email</Trans>
              </Label>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t`Your email address`}
                // off-scale: 16px below md stops iOS Safari zooming into a focused field.
                size="xl"
                className="mt-2 text-[16px]/6"
              />
            </div>
          )}
          {failure ? (
            <p role="alert" className="mt-3 w-full text-body text-destructive">
              {failure}
            </p>
          ) : null}
          <Button type="submit" size="lg" disabled={send.pending} className={submitClass}>
            <Trans>Send a new link</Trans>
          </Button>
        </>
      ) : null}
      <div className="mt-6">{onward}</div>
    </LinkResult>
  );
}

function Sent({ to }: { to: string }) {
  return (
    <p role="status" className="w-full text-center text-body text-muted-foreground">
      <Trans>We sent a new link to {to}.</Trans>
    </p>
  );
}

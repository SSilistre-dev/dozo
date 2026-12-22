import { useState } from "react";

/** How often to check a pasted code's exchange: the server finishes it within a second or two. */
export const CODE_EXCHANGE_POLL_MS = 1000;

/**
 * Which sign-in is exchanging a code that was just submitted, for the screens' Connecting. A
 * rejected submit ends it, so the code can be sent again; the end of the sign-in itself does not
 * need to, as `loginId` then names a sign-in no longer shown. A late answer of an earlier sign-in
 * never ends a newer one's exchange.
 */
export function useCodeExchange() {
  const [loginId, setLoginId] = useState<string | null>(null);
  return {
    loginId,
    async track<T>(submitted: string, submit: Promise<T>): Promise<T> {
      setLoginId(submitted);
      try {
        return await submit;
      } catch (error) {
        setLoginId((current) => (current === submitted ? null : current));
        throw error;
      }
    },
  };
}

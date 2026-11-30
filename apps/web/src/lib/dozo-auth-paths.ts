/** The addresses `App.tsx` gives to the auth page, with the mode each one shows. */
export const AUTH_MODES = {
  "/sign-in": "in",
  "/sign-in/email": "in",
  "/sign-up": "up",
  "/sign-up/email": "up",
  "/forgot-password": "forgot",
} as const;

export type AuthPath = keyof typeof AUTH_MODES;

/** The auth address `pathname` is, with or without a closing slash. */
export function authPath(pathname: string): AuthPath | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return Object.hasOwn(AUTH_MODES, path) ? (path as AuthPath) : undefined;
}

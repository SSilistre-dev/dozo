/** The app lock's choice and when it locks again: no device APIs, so a test can call them. */

export const DOZO_APP_LOCK_AFTER = [0, 1, 5, 15] as const;
export type DozoAppLockAfter = (typeof DOZO_APP_LOCK_AFTER)[number];
/** Minutes away before the app locks again; null is off. */
export type DozoAppLockSetting = DozoAppLockAfter | null;

export function readAppLockSetting(stored: string | null | undefined): DozoAppLockSetting {
  const minutes = Number(stored);
  return stored && DOZO_APP_LOCK_AFTER.some((after) => after === minutes)
    ? (minutes as DozoAppLockAfter)
    : null;
}

/** A clock that went back counts as away long enough: the lock fails closed. */
export function lockOnReturn(setting: DozoAppLockSetting, awaySince: number | null, now: number) {
  if (setting === null || awaySince === null) return false;
  const away = now - awaySince;
  return away < 0 || away >= setting * 60_000;
}

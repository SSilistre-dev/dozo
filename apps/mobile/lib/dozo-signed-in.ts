import { useEffect, useState, useSyncExternalStore } from "react";
import {
  currentReadySessionGeneration,
  snapshotSessionToken,
  subscribeSessionGeneration,
} from "./api/session";

/** Undefined until the session settles; a keychain read that failed says nothing either way. */
export function useSignedIn(): boolean | undefined {
  const generation = useSyncExternalStore(
    subscribeSessionGeneration,
    currentReadySessionGeneration,
  );
  const [signedIn, setSignedIn] = useState<boolean>();
  useEffect(() => {
    let active = true;
    void snapshotSessionToken().then((session) => {
      if (active && session.ok) setSignedIn(Boolean(session.value));
    });
    return () => {
      active = false;
    };
  }, [generation]);
  return signedIn;
}

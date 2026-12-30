import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import {
  currentReadySessionGeneration,
  currentSessionGeneration,
  settledSessionSnapshot,
  subscribeSessionGeneration,
} from "../api/session";
import { queryClient } from "../query/query";
import {
  AccessGate as UpstreamAccessGate,
  useAppAccess as useUpstreamAppAccess,
} from "./access-gate";
import { accessRefused } from "./dozo-access-refusal";

export { AppAccess } from "./access-gate";

/**
 * Upstream's gate, which opens the chats only once `me` and the billing status have answered. Here
 * every plan, Free included, may open its chats, and the server refuses paid use by itself. So
 * someone with a saved session waits for neither read: the saved chats open without a connection,
 * and only an answer that refuses access closes them.
 */
export function useAppAccess(): ReturnType<typeof useUpstreamAppAccess> {
  const access = useUpstreamAppAccess();
  const session = useSavedSession();
  if (access.state === "allowed" || access.state === "blocked") return access;
  if (access.state === "error" && accessRefused(access.error)) return access;
  if (session.data) return { state: "allowed" };
  return session.isPending ? { state: "loading" } : access;
}

/**
 * Whether a session is saved. A sign-in saves its token after it announces the new session, so this
 * is read again once the change has settled; upstream's own answer from before it says signed out.
 */
function useSavedSession() {
  const generation = useSyncExternalStore(subscribeSessionGeneration, currentSessionGeneration);
  const ready = useSyncExternalStore(subscribeSessionGeneration, currentReadySessionGeneration);
  return useQuery(
    {
      queryKey: ["dozo-saved-session", generation, ready],
      gcTime: 0,
      queryFn: async () => {
        const token = await settledSessionSnapshot();
        if (!token.ok) throw new Error("Session unavailable");
        return Boolean(token.value);
      },
    },
    queryClient,
  );
}

/** The fork's pairing screen, a way to sign in: open while signed out, as upstream's `pair` is. */
const SIGNED_OUT_ROUTE = "dozo-pair";

export function AccessGate({ children, route }: { children: ReactNode; route: string }) {
  return (
    <UpstreamAccessGate route={route === SIGNED_OUT_ROUTE ? "pair" : route}>
      {children}
    </UpstreamAccessGate>
  );
}

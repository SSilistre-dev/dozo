import type {
  Connection,
  Frame,
  PhoneAccount,
  PhoneDeviceDeps,
  PhoneKind,
  PhoneSettings,
  PhoneSwitchResult,
  Saved,
} from "./dozo-phone-device-types";
import {
  ALL_OFF,
  PHONE_CAPABILITIES_HEADER,
  PHONE_KINDS,
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  STABLE_MS,
  UNSUPPORTED,
} from "./dozo-phone-device-types";
import {
  answerRequest,
  anyOn,
  declaredKinds,
  isRecord,
  parseMessage,
  phoneMethods,
  phoneStorageKey,
  readSaved,
  socketUrl,
  validId,
} from "./dozo-phone-device-wire";
import { isRelayOrigin } from "./dozo-relay-connection";

// The phone's device connection: its switches, pairing and the WebSocket that answers the server's
// requests (dozo-phone-device.ts).

export function createPhoneDevice(deps: PhoneDeviceDeps) {
  let started = false;
  let account: PhoneAccount | null = null;
  let saved: { key: string; value: Saved } | null = null;
  let connection: Connection | null = null;
  let cancelRetry: (() => void) | null = null;
  let attempt = 0;
  const calls = new Map<string, { cancelled: boolean }>();
  const listeners = new Set<() => void>();
  let settings: PhoneSettings = { ready: false, ...ALL_OFF };
  let queue: Promise<unknown> = Promise.resolve();

  function publish() {
    const next: PhoneSettings = { ready: Boolean(account && saved), ...ALL_OFF };
    for (const kind of PHONE_KINDS) next[kind] = Boolean(saved?.value[kind]);
    if ((["ready", ...PHONE_KINDS] as const).every((name) => next[name] === settings[name])) return;
    settings = next;
    for (const listener of [...listeners]) listener();
  }

  /** One change at a time, so a switch and a reconnect never interleave their reads and writes. */
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    // The next task starts on either outcome (`then(task, task)`); the caller gets the failure.
    queue = run;
    return run;
  }

  function stopRetry() {
    cancelRetry?.();
    cancelRetry = null;
  }

  function cancelCalls() {
    for (const call of calls.values()) call.cancelled = true;
    calls.clear();
  }

  function close() {
    stopRetry();
    const open = connection;
    connection = null;
    cancelCalls();
    open?.socket.close();
  }

  function retry() {
    if (!started || cancelRetry || !deps.foreground()) return;
    const ceiling = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(attempt, 16));
    attempt += 1;
    // Full jitter keeps many phones from reconnecting in step after a server restart.
    const delay = ceiling / 2 + (ceiling / 2) * deps.random();
    cancelRetry = deps.later(() => {
      cancelRetry = null;
      void sync();
    }, delay);
  }

  /** Forgets a pairing the server ended, unless the phone has paired again since. */
  async function forget(key: string, token: string) {
    if (saved?.key === key && saved.value.device && saved.value.device.token !== token) return;
    if (connection?.token === token) close();
    if (saved?.key === key) saved = { key, value: { ...ALL_OFF } };
    publish();
    await deps.remove(key);
  }

  function lost(entry: Connection) {
    if (connection !== entry) return;
    connection = null;
    cancelCalls();
    entry.socket.close();
    if (entry.openedAt !== null && deps.now() - entry.openedAt >= STABLE_MS) attempt = 0;
    // A connection that never opened (a proxy, a deploy, the network) keeps its pairing and tries
    // again later: only a `revoked` message or the switch turned off forgets the token.
    retry();
  }

  type Call = { cancelled: boolean };

  function reply(entry: Connection, id: string, call: Call, frame: Frame) {
    if (call.cancelled || connection !== entry) return;
    entry.socket.send(JSON.stringify({ type: "frame", id, frame }));
  }

  function finish(id: string, call: Call) {
    if (calls.get(id) === call) calls.delete(id);
  }

  const METHODS = phoneMethods(deps);

  function receive(entry: Connection, data: unknown) {
    const message = parseMessage(data);
    if (!message) return;
    if (message.type === "revoked") {
      void serial(() => forget(entry.key, entry.token));
      return;
    }
    const id = message.id;
    if (!validId(id)) return;
    if (message.type === "cancel") {
      const call = calls.get(id);
      if (call) call.cancelled = true;
      calls.delete(id);
      return;
    }
    if (message.type !== "request" || calls.has(id)) return;
    const call: Call = { cancelled: false };
    calls.set(id, call);
    const request = message.request;
    const method = isRecord(request) ? METHODS.get(String(request.method)) : undefined;
    if (!isRecord(request) || !method) {
      reply(entry, id, call, { error: UNSUPPORTED });
      finish(id, call);
      return;
    }
    void answerRequest(deps, saved, entry.key, method, request).then((frames) => {
      for (const frame of frames) reply(entry, id, call, frame);
      finish(id, call);
    });
  }

  function open(target: Omit<Connection, "socket" | "openedAt">) {
    close();
    const socket = deps.connect(socketUrl(target.origin), {
      authorization: `Bearer ${target.token}`,
      [PHONE_CAPABILITIES_HEADER]: target.capabilities,
    });
    const entry: Connection = { ...target, socket, openedAt: null };
    connection = entry;
    socket.onopen = () => {
      if (connection === entry) entry.openedAt = deps.now();
    };
    socket.onmessage = (event) => {
      if (connection === entry) receive(entry, event.data);
    };
    socket.onclose = () => lost(entry);
    socket.onerror = () => lost(entry);
  }

  async function syncNow() {
    if (!started) {
      close();
      return;
    }
    let who: PhoneAccount | null;
    try {
      who = await deps.account();
    } catch {
      // Offline or the server did not answer: try again later, as after a dropped connection.
      close();
      retry();
      return;
    }
    if (!who || isRelayOrigin(who.origin)) {
      account = null;
      saved = null;
      close();
      publish();
      return;
    }
    const key = phoneStorageKey(who);
    if (saved?.key !== key) saved = { key, value: readSaved(await deps.load(key)) };
    account = who;
    publish();
    const { value } = saved;
    if (!value.device || !anyOn(value) || !deps.foreground()) {
      close();
      return;
    }
    const capabilities = await declaredKinds(deps, value);
    const current = connection;
    if (
      current &&
      current.key === key &&
      current.token === value.device.token &&
      current.capabilities === capabilities
    ) {
      return;
    }
    stopRetry();
    open({ key, token: value.device.token, capabilities, origin: who.origin });
  }

  function sync() {
    return serial(syncNow);
  }

  async function switchKind(kind: PhoneKind, on: boolean): Promise<PhoneSwitchResult> {
    await syncNow();
    const who = account;
    const current = saved;
    if (!who || !current) return "unavailable";
    if (on) {
      if (!deps[kind].available()) return "unavailable";
      const permission = await deps[kind].request();
      if (permission !== "granted") return permission;
      let device = current.value.device;
      if (!device) {
        const phone = deps.device();
        if (!phone) return "unavailable";
        const paired = await deps.pair(who.origin, phone);
        if (paired.userId !== who.userId) {
          await deps.unpair(who.origin, paired.token).catch(deps.report);
          throw new Error("The server paired another account");
        }
        device = { deviceId: paired.deviceId, token: paired.token };
      }
      const value: Saved = { ...current.value, [kind]: true, device };
      await deps.save(current.key, JSON.stringify(value));
      saved = { key: current.key, value };
      attempt = 0;
    } else if (current.value.device && anyOn({ ...current.value, [kind]: false })) {
      // Another kind is still on: the pairing stays, and this kind is no longer declared.
      const value: Saved = { ...current.value, [kind]: false };
      saved = { key: current.key, value };
      publish();
      await deps.save(current.key, JSON.stringify(value));
    } else {
      // Switching the last kind off unpairs: every bot asks again the next time one is on.
      // Requests that arrive meanwhile are answered as switched off.
      const { device } = current.value;
      saved = { key: current.key, value: { ...ALL_OFF, ...(device ? { device } : {}) } };
      publish();
      if (device) await deps.unpair(who.origin, device.token).catch(deps.report);
      await forget(current.key, device?.token ?? "");
    }
    publish();
    await syncNow();
    return "done";
  }

  let unwatch: (() => void) | null = null;
  return {
    /** Starts following the app; the returned function stops and closes the connection. */
    start(): () => void {
      if (!started) {
        started = true;
        unwatch = deps.watch(() => void sync());
      }
      void sync();
      return () => {
        started = false;
        unwatch?.();
        unwatch = null;
        void sync();
      };
    },
    sync,
    settings: () => settings,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Switches one kind; "denied" when the system refused, with the switch left off. */
    setSwitch: (kind: PhoneKind, on: boolean) => serial(() => switchKind(kind, on)),
  };
}

export type PhoneDevice = ReturnType<typeof createPhoneDevice>;

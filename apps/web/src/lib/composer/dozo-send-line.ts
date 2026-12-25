import type { ComposerMentionBinding } from "@rakazo/core";
import { useCallback, useRef, useState } from "react";
import {
  readComposerDraft,
  readComposerDraftBindings,
  replaceComposerDraft,
} from "./composer-draft";

/**
 * A chat's sends in the order they were typed. A send joins the line the moment it is made and
 * goes out once every send ahead of it was accepted; when one ahead fails, every send behind it
 * stops without going out.
 */
type SendTurn = {
  /** Nothing was ahead: the send may go at once, without waiting a tick. */
  first: boolean;
  /** True once every send ahead was accepted, false as soon as one of them failed. */
  ready: Promise<boolean>;
  done(accepted: boolean): void;
};

export function createSendLine() {
  const lines = new Map<string, { tail: Promise<boolean>; size: number }>();
  return {
    join(key: string): SendTurn {
      const line = lines.get(key) ?? { tail: Promise.resolve(true), size: 0 };
      lines.set(key, line);
      const first = line.size === 0;
      line.size += 1;
      const ahead = line.tail;
      let finish!: (accepted: boolean) => void;
      const mine = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      // A send stopped behind a failure settles as not accepted, so the stop reaches every send after it.
      line.tail = mine;
      let settled = false;
      return {
        first,
        ready: ahead,
        done(accepted) {
          if (settled) return;
          settled = true;
          finish(accepted);
          line.size -= 1;
          if (line.size === 0) lines.delete(key);
        },
      };
    },
    /** Some send of this chat has not settled yet. */
    holds: (key: string) => lines.has(key),
  };
}

const STOPPED = "dozo-send-stopped";

/** What a send that never went out rejects with, because a send ahead of it failed. */
export function sendStopped() {
  return Object.assign(new Error("A message ahead of this one was not sent"), { code: STOPPED });
}

export function isSendStopped(error: unknown) {
  return error instanceof Error && (error as { code?: unknown }).code === STOPPED;
}

/**
 * The files a chat's sends in the line still carry once one of them settles: the chat stays busy
 * with the others' files, or is free when none is left.
 */
export function releaseSend(
  sending: Map<string, readonly string[]>,
  key: string,
  fileIds: readonly string[],
  stillHeld: boolean,
) {
  const rest = (sending.get(key) ?? []).filter((id) => !fileIds.includes(id));
  if (stillHeld) sending.set(key, rest);
  else sending.delete(key);
}

type Armed<M, Q> = { target: M | null; quotes: readonly Q[] };

/**
 * The reply a send carries leaves the composer with it, as its files do, and comes back if the
 * send fails: a message typed while it is on its way is not a reply to the same message too.
 */
export function useHeldReplies() {
  const [held, setHeld] = useState<ReadonlySet<unknown>>(() => new Set());
  const heldRef = useRef(held);
  const change = useCallback((items: readonly unknown[], add: boolean) => {
    const next = new Set(heldRef.current);
    for (const item of items) {
      if (item === null) continue;
      if (add) next.add(item);
      else next.delete(item);
    }
    heldRef.current = next;
    setHeld(next);
  }, []);
  /** The armed reply without what a send on its way carries. */
  const unheld = useCallback(
    <M, Q extends { message: M }>(armed: Armed<M, Q>, current = false) => {
      const set = current ? heldRef.current : held;
      if (armed.quotes.length) {
        const quotes = armed.quotes.filter((quote) => !set.has(quote));
        if (quotes.length === armed.quotes.length) return armed;
        return { target: quotes[0]?.message ?? null, quotes };
      }
      return armed.target !== null && set.has(armed.target)
        ? { target: null, quotes: armed.quotes.slice(0, 0) }
        : armed;
    },
    [held],
  );
  return {
    unheld,
    hold: useCallback((items: readonly unknown[]) => change(items, true), [change]),
    release: useCallback((items: readonly unknown[]) => change(items, false), [change]),
  };
}

type Sent = {
  text: string;
  bindings: ComposerMentionBinding[];
  /** The draft as typed, which the composer's saved draft keeps until something else is typed. */
  typed: string;
  settled: boolean;
};
const sentDrafts = new Map<string, Sent[]>();

/**
 * The words a send carried as the composer held them: the saved draft (its mentions included)
 * with any skill picks the send put before it.
 */
function sentDraft(draftKey: string, sentText: string): Pick<Sent, "text" | "bindings"> {
  const text = readComposerDraft(draftKey);
  const bindings = readComposerDraftBindings(draftKey);
  const body = text.trim();
  const at = body
    ? sentText.indexOf(body)
    : (/^(?:\/\S+(?:\n|$))+/.exec(sentText)?.[0].length ?? 0);
  const picks = at > 0 ? sentText.slice(0, at).replace(/\n$/, "") : "";
  const skills = picks && text ? `${picks}\n` : picks;
  return {
    text: skills + text,
    bindings: bindings.map((binding) => ({
      ...binding,
      start: binding.start + skills.length,
      end: binding.end + skills.length,
    })),
  };
}

/**
 * Follows one composer send. When it fails while other sends of the same composer are in the
 * line, it and every send behind it come back into the composer in the order they were typed,
 * before anything typed since; nothing that was not sent is lost. A send that fails alone is left
 * to the composer, which puts an untouched draft back itself.
 */
export function followComposerSend(
  draftKey: string,
  sentText: string,
  result: Promise<boolean>,
): Promise<boolean> {
  if (!draftKey) return result;
  const line = sentDrafts.get(draftKey) ?? [];
  sentDrafts.set(draftKey, line);
  const entry: Sent = {
    ...sentDraft(draftKey, sentText),
    typed: readComposerDraft(draftKey),
    settled: false,
  };
  line.push(entry);
  const settle = (accepted: boolean) => {
    if (entry.settled) return;
    const at = line.indexOf(entry);
    const back = accepted || line.length === 1 ? [entry] : line.slice(at);
    for (const sent of back) sent.settled = true;
    line.splice(at, back.length);
    if (!line.length) sentDrafts.delete(draftKey);
    if (!accepted && back.length > 1) restore(draftKey, back);
  };
  return result.then(
    (accepted) => {
      settle(accepted);
      return accepted;
    },
    (error: unknown) => {
      settle(false);
      throw error;
    },
  );
}

function restore(draftKey: string, back: readonly Sent[]) {
  // The composer clears its field on a send but keeps the saved draft until the next edit, so a
  // saved draft that is still the newest send's words is that send, not something typed since.
  const saved = readComposerDraft(draftKey);
  const since = saved === back[back.length - 1]?.typed ? "" : saved;
  const parts = [
    ...back,
    { text: since, bindings: since ? readComposerDraftBindings(draftKey) : [] },
  ].filter((part) => part.text.trim());
  let text = "";
  const bindings: ComposerMentionBinding[] = [];
  for (const part of parts) {
    if (text) text += "\n";
    const offset = text.length;
    text += part.text;
    for (const binding of part.bindings)
      bindings.push({ ...binding, start: binding.start + offset, end: binding.end + offset });
  }
  replaceComposerDraft(draftKey, text, bindings);
}

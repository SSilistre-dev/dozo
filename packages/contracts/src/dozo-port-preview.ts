import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";

/**
 * A web server a bot runs on its computer, opened in the person's own browser. Off unless the
 * server is configured for it: `list` then answers no ports and `open` no address.
 */
export const dozoPortPreviewContract = /* @__PURE__ */ (() => ({
  /** The ports the bot opened for preview on its computer's current boot; never wakes it. */
  list: oc.input(z.object({ botId: Id })).output(z.object({ ports: z.array(z.number().int()) })),
  /** A single-use address that lets the caller in for an hour, or null when it cannot be had. */
  open: oc
    .input(z.object({ botId: Id, port: z.number().int().min(1024).max(65535) }))
    .output(z.object({ url: z.string().nullable() })),
}))();

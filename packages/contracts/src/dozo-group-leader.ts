import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";

/**
 * A group's leader: a member that a message naming nobody reaches alone. The leader answers it or
 * hands it to a better-suited member. Null when the group has none, and every member hears it.
 */
const DozoGroupLeaderSchema = /* @__PURE__ */ (() => z.object({ botId: Id.nullable() }))();
export type DozoGroupLeader = z.infer<typeof DozoGroupLeaderSchema>;

export const dozoGroupLeaderContract = /* @__PURE__ */ (() => ({
  get: oc.input(z.object({ groupId: Id })).output(DozoGroupLeaderSchema),
  /** Refused when the bot is not an active member of the group. */
  set: oc
    .input(z.object({ groupId: Id, botId: Id.nullable() }))
    .output(DozoGroupLeaderSchema),
}))();

import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "./ids.js";

/**
 * A site the bot's browser holds cookies for, by name and time only. Cookie values never leave
 * the bot's computer: this shape has no field that could carry one, and the server reads none.
 */
export const DozoSiteSessionSchema = /* @__PURE__ */ (() =>
  z.object({
    /** The registrable domain, such as `example.com` or `alice.github.io`. */
    site: z.string(),
    /** When the oldest cookie the site still has was set; null until the browser has saved it. */
    since: z.string().nullable(),
    /** When the browser last sent one of its cookies; null until the browser has saved it. */
    lastUsedAt: z.string().nullable(),
  }))();
export type DozoSiteSession = z.infer<typeof DozoSiteSessionSchema>;

export const DozoSiteSessionListSchema = /* @__PURE__ */ (() =>
  z.object({
    sites: z.array(DozoSiteSessionSchema),
    /** Only the bot's owner can choose the browser for their main chat. */
    paired: z
      .object({
        devices: z.array(z.object({ deviceId: Id, name: z.string() })),
        selected: z.object({ name: z.string(), connected: z.boolean() }).nullable(),
      })
      .optional(),
  }))();
export type DozoSiteSessionList = z.infer<typeof DozoSiteSessionListSchema>;

/** An http(s) address without a user name or password, as the bot's browser may open it. */
export const DozoSignInUrl = z
  .string()
  .trim()
  .max(2048)
  .transform((value) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`))
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !!url.hostname;
  }, "Enter a web address");

const BotInput = /* @__PURE__ */ (() => z.object({ botId: Id }))();

export const dozoSiteSessionsContract = /* @__PURE__ */ (() => ({
  /** Empty while the computer is not running or cannot tell. */
  list: oc.input(BotInput).output(DozoSiteSessionListSchema),
  /** Opens only the named site's home in this bot's separate browser on the selected device. */
  signInOnDevice: oc
    .input(BotInput.extend({ deviceId: Id, site: z.string().min(1).max(253) }))
    .output(z.object({ signedIn: z.boolean() })),
  /** Resets the main chat's browser preference, leaving the device profile untouched. */
  restoreDefault: oc.input(BotInput).output(z.object({ ok: z.literal(true) })),
  /** Removes one site's cookies and storage from the bot's browser, or every site's without one. */
  signOut: oc
    .input(BotInput.extend({ site: z.string().min(1).max(253).optional() }))
    .output(z.object({ ok: z.literal(true) })),
  /** Takes control for the caller and opens the address in the bot's browser. */
  signIn: oc
    .input(BotInput.extend({ url: DozoSignInUrl }))
    .output(z.object({ leaseId: z.string(), expiresAt: z.string() })),
}))();

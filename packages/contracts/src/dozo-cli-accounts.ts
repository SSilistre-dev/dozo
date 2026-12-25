import { oc } from "@orpc/contract";
import * as z from "zod";

/** The most a person's own agent may hold, the same for the form and the server. */
export const DOZO_CUSTOM_AGENT_LIMITS = {
  agents: 8,
  name: 40,
  command: 512,
  args: 32,
  arg: 1024,
  envNames: 16,
} as const;
/** The name of an environment variable an agent is given from the person's login shell. */
export const DOZO_ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

/** An agent the person adds: a program on their own computer that speaks the agent protocol. */
export const DozoCustomAgentInputSchema = /* @__PURE__ */ (() =>
  z.object({
    name: z.string().trim().min(1).max(DOZO_CUSTOM_AGENT_LIMITS.name),
    command: z.string().trim().min(1).max(DOZO_CUSTOM_AGENT_LIMITS.command),
    args: z
      .array(z.string().max(DOZO_CUSTOM_AGENT_LIMITS.arg))
      .max(DOZO_CUSTOM_AGENT_LIMITS.args)
      .default([]),
    envNames: z
      .array(z.string().regex(DOZO_ENV_NAME))
      .max(DOZO_CUSTOM_AGENT_LIMITS.envNames)
      .default([]),
  }))();

/** A provider's command-line tool on the server's own computer, as settings show it. */
export const DozoCliToolSchema = /* @__PURE__ */ (() =>
  z.object({
    provider: z.string(),
    name: z.string(),
    /** A model the bot talks through, or an agent that runs the bot's whole turn as the person. */
    mode: z.enum(["model", "agent"]),
    /** Installed where the server runs. */
    found: z.boolean(),
    /** The person's own sign-in is there; null when the tool would not say. */
    signedIn: z.boolean().nullable(),
    /** A connection already uses the person's own sign-in. */
    connected: z.boolean(),
    /** Another account may still be added. */
    canAdd: z.boolean(),
    /** An agent whose maker's terms count this use as a reason to close the account. */
    termsRisk: z.boolean().optional(),
    /** The maker's own page to get an agent from (https, fixed), while it is not installed. */
    downloadUrl: z
      .string()
      .regex(/^https:\/\//)
      .optional(),
    /** The paired computer an agent runs on (a hosted server's agents), which the row connects. */
    deviceId: z.string().min(1).max(64).optional(),
    /** Another account's sign-in in progress, with the address the tool printed, or why it ended. */
    login: z
      .object({
        status: z.enum(["waiting", "failed"]),
        url: z.string().optional(),
        error: z.string().optional(),
      })
      .optional(),
    /** The person's own agent, which they may change or remove. */
    custom: z
      .object({
        id: z.string(),
        command: z.string(),
        args: z.array(z.string()),
        envNames: z.array(z.string()),
      })
      .optional(),
  }))();
export type DozoCliTool = z.infer<typeof DozoCliToolSchema>;

const DozoCliToolsSchema = /* @__PURE__ */ (() =>
  z.object({
    tools: z.array(DozoCliToolSchema),
    /** The person may add an agent of their own now. */
    canAddAgent: z.boolean().optional(),
  }))();
const Provider = /* @__PURE__ */ (() => z.object({ provider: z.string().min(1).max(100) }))();

const dozoCliAccountsContractValue = /* @__PURE__ */ (() => ({
  /** Empty unless the server runs on the person's own computer and serves only them. */
  list: oc.output(DozoCliToolsSchema),
  /**
   * Connects the tool's own sign-in on this computer. An agent needs `consent`: the person agreed
   * to what agent mode means.
   */
  connect: oc
    .input(
      Provider.extend({
        consent: z.boolean().optional(),
        termsConsent: z.boolean().optional(),
        deviceId: z.string().min(1).max(64).optional(),
      }),
    )
    .output(DozoCliToolsSchema),
  /** Starts the tool's own sign-in of another account, in a home of its own. */
  addAccount: oc.input(Provider).output(DozoCliToolsSchema),
  /** Hands a code the tool's sign-in asks for to it. */
  sendCode: oc
    .input(Provider.extend({ code: z.string().min(1).max(512) }))
    .output(DozoCliToolsSchema),
  /** Ends a sign-in in progress, or clears one that did not finish. */
  cancelLogin: oc.input(Provider).output(DozoCliToolsSchema),
  /** Adds the person's own agent, or changes it when `id` names one. */
  saveAgent: oc
    .input(DozoCustomAgentInputSchema.extend({ id: z.string().min(1).max(64).optional() }))
    .output(DozoCliToolsSchema),
  /** Removes the person's own agent and its connection. */
  removeAgent: oc.input(z.object({ id: z.string().min(1).max(64) })).output(DozoCliToolsSchema),
}))();
type DozoCliAccountsShape = typeof dozoCliAccountsContractValue;
/** An interface, so the app contract's type names it instead of spelling it out (TS7056). */
export interface DozoCliAccountsContract extends DozoCliAccountsShape {}
export const dozoCliAccountsContract: DozoCliAccountsContract = dozoCliAccountsContractValue;

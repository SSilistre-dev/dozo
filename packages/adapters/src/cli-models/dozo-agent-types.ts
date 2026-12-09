import type { LocalCliHost } from "./dozo-cli-driver.js";

// What an agent driver and its session look like, and the fixed texts of agent mode.

/** What an agent session reports during one turn. */
export type AgentSessionEvent =
  | { type: "text"; text: string }
  /** Something the agent did on its own, for the run's progress line. */
  | { type: "activity"; text: string }
  /** The agent waits for the person before it goes on. */
  | { type: "approval"; id: string; summary: string; detail?: string }
  /** The account's usage ran out, with when it opens again (epoch ms) when the agent said. */
  | { type: "limit"; resetsAt?: number }
  | { type: "done" }
  | { type: "failed"; message: string };

export type AgentDecision = "accept" | "decline";

/** One agent process for one run: its turns, in order, and the answers to what it asked. */
export interface AgentSession {
  /** Starts a turn; its events end with `done` or `failed`, and pause at each `approval`. */
  turn(input: string): AsyncIterable<AgentSessionEvent>;
  /** Answers the approval the turn waits on: once, or not at all. Never for the session. */
  answer(id: string, decision: AgentDecision): Promise<void>;
  /** Stops the turn in progress. */
  interrupt(): Promise<void>;
  /** Ends the process and what it started. */
  close(): void;
}

export interface AgentStart {
  host: LocalCliHost;
  /** An empty folder of the bot's own the agent works in. */
  cwd: string;
  model: string;
  instructions: string;
  /** How the agent starts the bridge to Dozo's tools: a stdio MCP server. */
  bridge: { command: string; args: string[]; env: Record<string, string> };
}

export interface AgentDriver {
  /** The provider id its connections are stored under. */
  provider: string;
  name: string;
  command: string;
  /**
   * The catalog provider whose model ids the agent takes; none for an agent that chooses its own
   * model, which the catalog then lists as one model, the agent's own choice.
   */
  modelSource?: string;
  /** Its maker's terms put the person's account at risk when it is used outside their products. */
  termsRisk?: true;
  /** The maker's own page to get the agent from: fixed, https, shown when it is not installed. */
  downloadUrl?: string;
  /** Whether the agent is on the person's PATH. */
  installed(host: LocalCliHost): Promise<boolean>;
  /** Checks, when connecting, that this agent can be driven here; the reason when it cannot. */
  selfTest(host: LocalCliHost, workDir: string): Promise<string | undefined>;
  start(options: AgentStart): Promise<AgentSession>;
}

/** The model id of an agent that chooses its own model. */
export const AGENT_OWN_MODEL = "default";

/** The provider id of an agent a person added themselves begins so (acp/dozo-custom-agents.ts). */
export const CUSTOM_AGENT_PREFIX = "custom-agent-";

/** The one action the person may take on an agent's request besides declining it. */
export const ALLOW_ONCE = "Allow once";
export const DECLINE = "Decline";

export const AGENT_INTERRUPTED_ERROR =
  "The agent was interrupted: its process ended before this turn finished. Send the message again.";
export const AGENT_OWN_RUNS_ONLY =
  "Agent mode runs only for your own messages in Dozo, never for chat apps, other bots or webhooks.";
export const AGENT_RECONNECT_ERROR =
  "This agent connection was not made in Settings. Connect the agent again there.";
export const AGENT_TOKEN_TEXT =
  "Agent mode does not run in a chat that text sent with an access token reached. Trust the bot again first.";
export const AGENT_BRIDGE_PAUSED =
  "Waiting for the person's approval in Dozo. Stop here; you will be told when it is answered.";

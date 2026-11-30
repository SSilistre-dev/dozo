import type { MeasuredCall } from "./measurement.js";

// The fake model endpoint of the token benchmark: how it counts tokens, models a prefix cache and
// answers a request with its scripted reply.

/** The fake model's rules, stored with every result so a baseline says what it measured. */
export const FAKE_PROVIDER = {
  tokenizer: "ceil(utf8 bytes / 4) per request part",
  cache:
    "prefix cache per thread: a request reads the longest byte prefix it shares with an earlier request of the same thread, up to what that request wrote; every request of at least minimumTokens writes its block-aligned prefix",
  minimumTokens: 1024,
  blockTokens: 128,
} as const;

export type ScriptedReply =
  | { text: string }
  | { tool: string; args: Record<string, unknown> }
  | { tools: Array<{ tool: string; args: Record<string, unknown> }> }
  /**
   * A built-in the model calls directly when it is in the tool list, and otherwise reaches as the
   * runtime tells it to: find_tool for its parameters, then use_tool (one more model call).
   */
  | { builtin: string; args: Record<string, unknown> };

/** The model's reply to one request: a built-in call resolved against the tools it was sent. */
export function resolveReply(reply: ScriptedReply, body: WireBody): ScriptedReply[] {
  if (!("builtin" in reply)) return [reply];
  const listed = (body.tools ?? []).some(
    (tool) => (tool as { function?: { name?: string } }).function?.name === reply.builtin,
  );
  return listed
    ? [{ tool: reply.builtin, args: reply.args }]
    : [
        { tool: "find_tool", args: { names: [reply.builtin] } },
        { tool: "use_tool", args: { name: reply.builtin, arguments: reply.args } },
      ];
}

type SentReply = Exclude<ScriptedReply, { builtin: string }>;

/** The parts of a request the input tokens are split into. */
export const COMPONENTS = [
  "system",
  "tools",
  "history",
  "prompt",
  "toolCalls",
  "toolResults",
] as const;
export type Component = (typeof COMPONENTS)[number];

type WireMessage = { role: string; content?: unknown; tool_calls?: unknown[] };
export type WireBody = { messages: WireMessage[]; tools?: unknown[] };

export const tokensOf = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);

/** Splits one request into components. The current turn starts at the last plain user message. */
export function requestComponents(body: WireBody): Record<Component, number> {
  const parts = Object.fromEntries(COMPONENTS.map((c) => [c, 0])) as Record<Component, number>;
  parts.tools = body.tools?.length ? tokensOf(JSON.stringify(body.tools)) : 0;
  const lastUser = body.messages.findLastIndex((m) => m.role === "user");
  body.messages.forEach((message, index) => {
    const tokens = tokensOf(JSON.stringify(message));
    const part: Component =
      message.role === "system" || message.role === "developer"
        ? "system"
        : index < lastUser
          ? "history"
          : message.role === "user"
            ? "prompt"
            : message.role === "tool"
              ? "toolResults"
              : "toolCalls";
    parts[part] += tokens;
  });
  return parts;
}

/** The bytes a prefix cache compares, in the order providers cache them: tools, then messages. */
export const prefixText = (body: WireBody) =>
  [JSON.stringify(body.tools ?? []), ...body.messages.map((m) => JSON.stringify(m))].join("\n");

function sharedPrefixBytes(a: string, b: string) {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  const end = Math.min(left.length, right.length);
  let i = 0;
  while (i < end && left[i] === right[i]) i++;
  return i;
}

const blockFloor = (tokens: number) =>
  Math.floor(tokens / FAKE_PROVIDER.blockTokens) * FAKE_PROVIDER.blockTokens;

/** Usage the fake reports for one request, given the prefixes the thread has written so far. */
export function fakeUsage(body: WireBody, written: string[], outputTokens: number) {
  const components = requestComponents(body);
  const promptTokens = COMPONENTS.reduce((n, c) => n + components[c], 0);
  const text = prefixText(body);
  const cacheable = promptTokens >= FAKE_PROVIDER.minimumTokens;
  let read = 0;
  if (cacheable)
    for (const earlier of written)
      read = Math.max(
        read,
        blockFloor(Math.min(sharedPrefixBytes(text, earlier), Buffer.byteLength(earlier)) / 4),
      );
  read = Math.min(read, blockFloor(promptTokens));
  const write = cacheable ? blockFloor(promptTokens) - read : 0;
  if (cacheable) written.push(text);
  return {
    components,
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: outputTokens,
      total_tokens: promptTokens + outputTokens,
      prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write },
    },
  };
}

function sse(reply: SentReply, usage: unknown, call: number) {
  const chunk = (delta: unknown, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: `bench-${call}`, object: "chat.completion.chunk", created: 0, model: "bench", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const calls = "text" in reply ? [] : "tools" in reply ? reply.tools : [reply];
  const body =
    "text" in reply
      ? chunk({ role: "assistant", content: reply.text }) + chunk({}, "stop")
      : chunk({
          role: "assistant",
          tool_calls: calls.map((c, index) => ({
            index,
            id: `call_${call}_${index}`,
            type: "function",
            function: { name: c.tool, arguments: JSON.stringify(c.args) },
          })),
        }) + chunk({}, "tool_calls");
  return `${body}data: ${JSON.stringify({ id: `bench-${call}`, choices: [], usage })}\n\ndata: [DONE]\n\n`;
}

function replyTokens(reply: SentReply) {
  if ("text" in reply) return tokensOf(reply.text);
  const calls = "tools" in reply ? reply.tools : [reply];
  return calls.reduce((n, c) => n + tokensOf(c.tool + JSON.stringify(c.args)), 0);
}

export type BenchCall = MeasuredCall & {
  components: Record<Component, number>;
  /** The request as sent, for tests that compare consecutive calls. */
  body: WireBody;
};

/** A fake endpoint for one task: scripted replies, computed usage, per-thread prefix cache. */
export function fakeModelFetch(script: ScriptedReply[], calls: BenchCall[]) {
  const written: string[] = [];
  const pending = [...script];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as WireBody;
    const [first, ...rest] = resolveReply(pending.shift() ?? { text: "Done." }, body);
    pending.unshift(...rest);
    const reply = first as SentReply;
    const { components, usage } = fakeUsage(body, written, replyTokens(reply));
    calls.push({
      id: `call-${calls.length + 1}`,
      components,
      body,
      inputTokens:
        usage.prompt_tokens -
        usage.prompt_tokens_details.cached_tokens -
        usage.prompt_tokens_details.cache_write_tokens,
      outputTokens: usage.completion_tokens,
      cacheReadTokens: usage.prompt_tokens_details.cached_tokens,
      cacheWriteTokens: usage.prompt_tokens_details.cache_write_tokens,
      cacheWrite1hTokens: 0,
    });
    return new Response(sse(reply, usage, calls.length), {
      headers: { "content-type": "text/event-stream" },
    });
  };
  return fetch;
}

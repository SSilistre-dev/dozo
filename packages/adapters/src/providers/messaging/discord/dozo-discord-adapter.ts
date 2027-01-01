import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import {
  asRecord,
  deadlineSignal,
  OFFICIAL_REPO_URL,
  parseRetryAfter,
  readResponseWithin,
  withAbort,
} from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import type {
  Adapter,
  AdapterPostableMessage,
  Attachment,
  ChatInstance,
  EmojiValue,
  FetchOptions,
  FetchResult,
  FileUpload,
  FormattedContent,
  RawMessage,
  Root,
  ThreadInfo,
} from "chat";
import {
  BaseFormatConverter,
  convertEmojiPlaceholders,
  defaultEmojiResolver,
  Message,
  parseMarkdown,
  stringifyMarkdown,
} from "chat";
import {
  MESSAGING_SEND_TIMEOUT_MS,
  stringField,
} from "../../../messaging/messaging-platform-descriptor.js";
import {
  ProviderHttpError,
  providerHttp,
  providerHttpJson,
} from "../../../network/provider-http.js";
import type { DiscordGatewayOptions } from "./dozo-discord-gateway.js";
import { DISCORD_GATEWAY_INTENTS, DiscordGateway } from "./dozo-discord-gateway.js";

const DEFAULT_API_BASE_URL = "https://discord.com/api/v10";
const USER_AGENT = `DiscordBot (${OFFICIAL_REPO_URL}, 1)`;
const ATTACHMENT_DOWNLOAD_MS = 60_000;
/** Default message and reply-with-mention: everything else is a system notice. */
const USER_MESSAGE_TYPES = new Set([0, 19]);
/**
 * The gateway never redelivers, so a message whose processing failed is retried here, like
 * Photon's stream. Downstream client nonces make a repeat that partly succeeded harmless.
 */
const INBOUND_RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

interface DiscordThreadId {
  /** "@me" for a direct message. */
  guildId: string;
  channelId: string;
}

interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}

interface DiscordAttachment {
  filename: string;
  url: string;
  content_type?: string;
  size?: number;
}

interface DiscordMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: DiscordUser;
  content: string;
  timestamp: string;
  edited_timestamp?: string | null;
  type: number;
  webhook_id?: string;
  mentions?: DiscordUser[];
  attachments?: DiscordAttachment[];
}

interface DozoDiscordAdapterConfig {
  botToken: string;
  /** Opens the gateway on initialize; true only in the process that owns the inbound sink. */
  receive: boolean;
  fetch?: typeof globalThis.fetch;
  apiBaseUrl?: string;
  gateway?: (options: DiscordGatewayOptions) => { start(): void; stop(): Promise<void> };
}

/** A failed Discord REST call. `retryAfter` is in seconds, as the messaging surface reads it. */
export class DiscordApiError extends Error {
  override readonly name = "DiscordApiError";

  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

/** Discord renders Markdown itself, so the converter only parses and prints it. */
class DiscordFormat extends BaseFormatConverter {
  override fromAst(ast: Root): string {
    return stringifyMarkdown(ast).trim();
  }

  override toAst(text: string): Root {
    return parseMarkdown(text);
  }
}

const discordFormat = new DiscordFormat();

/**
 * Discord bot over the REST API and the gateway, without discord.js. Inbound arrives only over the
 * gateway: DMs, and guild messages that mention the bot (the only guild messages whose text a bot
 * without the message-content intent receives).
 */
export class DozoDiscordAdapter implements Adapter<DiscordThreadId, DiscordMessage> {
  readonly name = "discord";
  verifiedLinkAddress: string | undefined;

  private chat: ChatInstance | undefined;
  private gateway: { start(): void; stop(): Promise<void> } | undefined;
  private readonly retries = new Set<ReturnType<typeof setTimeout>>();
  private botId: string | undefined;
  private botName: string | undefined;
  private addressLookup: Promise<string | undefined> | undefined;
  private nextAddressLookupAt = 0;
  private readonly apiBaseUrl: string;

  constructor(private readonly config: DozoDiscordAdapterConfig) {
    this.apiBaseUrl = config.apiBaseUrl ?? DEFAULT_API_BASE_URL;
  }

  get userName(): string {
    return this.botName ?? "bot";
  }

  get botUserId(): string | undefined {
    return this.botId;
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.chat = chat;
    if (!this.config.receive || this.gateway) return;
    const open =
      this.config.gateway ?? ((options: DiscordGatewayOptions) => new DiscordGateway(options));
    this.gateway = open({
      token: this.config.botToken,
      intents: DISCORD_GATEWAY_INTENTS,
      onDispatch: (type, data) => this.dispatch(type, data),
      fetch: this.config.fetch,
      apiBaseUrl: this.apiBaseUrl,
    });
    this.gateway.start();
  }

  /** The surface calls this to stop receiving; a later initialize opens a new gateway. */
  async stopPolling(): Promise<void> {
    const gateway = this.gateway;
    this.gateway = undefined;
    for (const timer of this.retries) clearTimeout(timer);
    this.retries.clear();
    await gateway?.stop();
  }

  async disconnect(): Promise<void> {
    await this.stopPolling();
  }

  encodeThreadId({ guildId, channelId }: DiscordThreadId): string {
    return `${this.name}:${guildId}:${channelId}`;
  }

  decodeThreadId(threadId: string): DiscordThreadId {
    const [prefix, guildId, channelId, ...rest] = threadId.split(":");
    if (prefix !== this.name || !guildId || !channelId || rest.length > 0) {
      throw new Error(`Invalid Discord thread ID: ${threadId}`);
    }
    return { guildId, channelId };
  }

  isDM(threadId: string): boolean {
    return this.decodeThreadId(threadId).guildId === "@me";
  }

  /** Every Discord channel, guild thread or DM is its own conversation. */
  channelIdFromThreadId(threadId: string): string {
    return threadId;
  }

  renderFormatted(content: FormattedContent): string {
    return discordFormat.fromAst(content);
  }

  async handleWebhook(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  }

  parseMessage(raw: DiscordMessage): Message<DiscordMessage> {
    return this.toMessage(
      raw,
      this.encodeThreadId({ guildId: raw.guild_id ?? "@me", channelId: raw.channel_id }),
    );
  }

  async postMessage(
    threadId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<DiscordMessage>> {
    const payload = { content: outboundText(message), allowed_mentions: { parse: [] } };
    const files = outboundFiles(message);
    let body: unknown = payload;
    if (files.length > 0) {
      const form = new FormData();
      form.append("payload_json", JSON.stringify(payload));
      for (const [index, file] of files.entries()) {
        form.append(`files[${index}]`, file.blob, file.name);
      }
      body = form;
    }
    const sent = (await this.request(
      "POST",
      `${this.channelPath(threadId)}/messages`,
      body,
    )) as DiscordMessage;
    return { id: sent.id, threadId, raw: sent };
  }

  async editMessage(
    threadId: string,
    messageId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<DiscordMessage>> {
    const edited = (await this.request(
      "PATCH",
      `${this.channelPath(threadId)}/messages/${encodeURIComponent(messageId)}`,
      { content: outboundText(message), allowed_mentions: { parse: [] } },
    )) as DiscordMessage;
    return { id: edited.id, threadId, raw: edited };
  }

  async deleteMessage(threadId: string, messageId: string): Promise<void> {
    await this.request(
      "DELETE",
      `${this.channelPath(threadId)}/messages/${encodeURIComponent(messageId)}`,
    );
  }

  async addReaction(threadId: string, messageId: string, emoji: EmojiValue | string) {
    await this.request("PUT", this.reactionPath(threadId, messageId, emoji));
  }

  async removeReaction(threadId: string, messageId: string, emoji: EmojiValue | string) {
    await this.request("DELETE", this.reactionPath(threadId, messageId, emoji));
  }

  async startTyping(threadId: string): Promise<void> {
    await this.request("POST", `${this.channelPath(threadId)}/typing`);
  }

  async fetchMessages(
    threadId: string,
    options: FetchOptions = {},
  ): Promise<FetchResult<DiscordMessage>> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const forward = options.direction === "forward";
    const query = new URLSearchParams({ limit: String(limit) });
    if (forward) query.set("after", options.cursor ?? "0");
    else if (options.cursor) query.set("before", options.cursor);
    const page = (await this.request(
      "GET",
      `${this.channelPath(threadId)}/messages?${query}`,
    )) as DiscordMessage[];
    // Discord lists newest first; snowflake ids grow with time.
    const messages = page
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
      .map((raw) => this.toMessage(raw, threadId));
    const edge = forward ? messages.at(-1) : messages[0];
    return { messages, ...(page.length === limit && edge ? { nextCursor: edge.id } : {}) };
  }

  async fetchThread(threadId: string): Promise<ThreadInfo> {
    return { id: threadId, channelId: threadId, isDM: this.isDM(threadId), metadata: {} };
  }

  async openDM(userId: string): Promise<string> {
    const channel = asRecord(
      await this.request("POST", "/users/@me/channels", { recipient_id: userId }),
    );
    const channelId = channel ? stringField(channel, "id") : undefined;
    if (!channelId) throw new DiscordApiError("Discord returned no DM channel", 502);
    return this.encodeThreadId({ guildId: "@me", channelId });
  }

  /** The bot's name as people find it, cached 5 minutes; a failure never keeps an address. */
  async resolveLinkAddress(signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    if (Date.now() < this.nextAddressLookupAt) return this.verifiedLinkAddress;
    this.addressLookup ??= this.lookUpIdentity().finally(() => {
      this.addressLookup = undefined;
    });
    return withAbort(this.addressLookup, signal);
  }

  async fetchChannelName(threadId: string): Promise<string | null> {
    const channel = asRecord(await this.request("GET", this.channelPath(threadId)));
    return (channel && stringField(channel, "name")) ?? null;
  }

  private async lookUpIdentity(): Promise<string | undefined> {
    try {
      const me = asRecord(await this.request("GET", "/users/@me"));
      const username = me ? stringField(me, "username")?.trim() : undefined;
      if (me && username) this.learnIdentity(stringField(me, "id"), username);
      this.verifiedLinkAddress = username ? `@${username}` : undefined;
      this.nextAddressLookupAt = Date.now() + (username ? 300_000 : 30_000);
      return this.verifiedLinkAddress;
    } catch {
      this.verifiedLinkAddress = undefined;
      this.nextAddressLookupAt = Date.now() + 30_000;
      throw new Error("Messaging link address unavailable");
    }
  }

  private learnIdentity(id: string | undefined, username: string | undefined): void {
    this.botId = id ?? this.botId;
    this.botName = username ?? this.botName;
  }

  private async dispatch(type: string, data: unknown): Promise<void> {
    if (type === "READY") {
      const user = asRecord(asRecord(data)?.user);
      if (user) this.learnIdentity(stringField(user, "id"), stringField(user, "username"));
      return;
    }
    if (type !== "MESSAGE_CREATE" || !this.accepts(data as DiscordMessage)) return;
    await this.process(this.parseMessage(data as DiscordMessage), 0);
  }

  private accepts(message: DiscordMessage): boolean {
    if (!USER_MESSAGE_TYPES.has(message.type) || message.webhook_id) return false;
    if (message.author.bot || message.author.id === this.botId) return false;
    return !message.guild_id || this.mentionsMe(message);
  }

  private mentionsMe(message: DiscordMessage): boolean {
    return this.botId !== undefined && (message.mentions ?? []).some(({ id }) => id === this.botId);
  }

  private async process(message: Message<DiscordMessage>, attempt: number): Promise<void> {
    const chat = this.chat;
    if (!chat) return;
    try {
      // A retry must skip the SDK's dedupe: the first attempt already marked the message seen.
      await chat.processMessage(
        this,
        message.threadId,
        message,
        attempt > 0 ? { deduplicate: false } : undefined,
      );
    } catch (error) {
      const delay = INBOUND_RETRY_DELAYS_MS[attempt];
      getLogger().warn("discord inbound processing failed", {
        reason: error instanceof Error ? error.name : typeof error,
        retrying: delay !== undefined && this.gateway !== undefined,
      });
      if (delay === undefined || !this.gateway) return;
      const timer = setTimeout(() => {
        this.retries.delete(timer);
        void this.process(message, attempt + 1);
      }, delay);
      timer.unref();
      this.retries.add(timer);
    }
  }

  private toMessage(raw: DiscordMessage, threadId: string): Message<DiscordMessage> {
    const content = raw.content
      .replace(/<@!?(\d+)>/g, (mention, id: string) => (id === this.botId ? "" : mention))
      .trim();
    const { author } = raw;
    return new Message({
      id: raw.id,
      threadId,
      ...discordFormat.parseIncoming(content),
      raw,
      author: {
        userId: author.id,
        userName: author.username,
        fullName: author.global_name || author.username,
        isBot: author.bot === true,
        isMe: author.id === this.botId,
      },
      metadata: { dateSent: new Date(raw.timestamp), edited: Boolean(raw.edited_timestamp) },
      isMention: this.mentionsMe(raw),
      attachments: (raw.attachments ?? []).map((file) => this.toAttachment(file)),
    });
  }

  private toAttachment(file: DiscordAttachment): Attachment {
    const kind = file.content_type?.split("/")[0];
    return {
      type: kind === "image" || kind === "video" || kind === "audio" ? kind : "file",
      url: file.url,
      name: file.filename,
      mimeType: file.content_type,
      size: file.size,
      // Discord's CDN links are signed; the bot token is never sent there.
      fetchData: async () => {
        const signal = deadlineSignal(ATTACHMENT_DOWNLOAD_MS);
        try {
          const response = await providerHttp({ url: file.url, signal, fetch: this.config.fetch });
          const bytes = await readResponseWithin(response, {
            maxBytes: ATTACHMENT_MAX_BYTES,
            signal,
          });
          return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        } catch (error) {
          if (!(error instanceof ProviderHttpError)) throw error;
          throw new DiscordApiError(
            `Discord file download failed (${error.status})`,
            error.status,
            undefined,
            error.retryAfterMs ? error.retryAfterMs / 1000 : undefined,
          );
        }
      },
    };
  }

  private channelPath(threadId: string): string {
    return `/channels/${encodeURIComponent(this.decodeThreadId(threadId).channelId)}`;
  }

  private reactionPath(threadId: string, messageId: string, emoji: EmojiValue | string): string {
    const message = `${this.channelPath(threadId)}/messages/${encodeURIComponent(messageId)}`;
    return `${message}/reactions/${encodeURIComponent(defaultEmojiResolver.toDiscord(emoji))}/@me`;
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response | undefined;
    try {
      return await providerHttpJson({
        url: `${this.apiBaseUrl}${path}`,
        method,
        headers: { Authorization: `Bot ${this.config.botToken}`, "User-Agent": USER_AGENT },
        ...(body instanceof FormData ? { rawBody: body } : { body }),
        timeoutMs: MESSAGING_SEND_TIMEOUT_MS,
        fetch: this.config.fetch,
        emptyValue: null,
        readErrorBody: true,
        // Keep a permanent refusal even when its body is unreadable or over the byte limit.
        onResponse: (received) => {
          response = received;
        },
      });
    } catch (error) {
      if (response && !response.ok) throw apiError(response, error, this.config.botToken);
      if (response && error instanceof SyntaxError) return null;
      throw error;
    }
  }
}

function outboundText(message: AdapterPostableMessage): string {
  const text =
    typeof message === "object" && "markdown" in message
      ? message.markdown
      : discordFormat.renderPostable(message);
  return convertEmojiPlaceholders(text, "discord");
}

/** The surface sends a file as `attachments: [{ data, name }]` or `files: [{ data, filename }]`. */
function outboundFiles(message: AdapterPostableMessage): { name: string; blob: Blob }[] {
  if (typeof message !== "object") return [];
  const { attachments = [], files = [] } = message as {
    attachments?: Attachment[];
    files?: FileUpload[];
  };
  return [
    ...attachments.flatMap((file) =>
      file.data ? [{ name: file.name ?? "file", blob: toBlob(file.data, file.mimeType) }] : [],
    ),
    ...files.map((file) => ({ name: file.filename, blob: toBlob(file.data, file.mimeType) })),
  ];
}

function toBlob(data: Buffer | Blob | ArrayBuffer, type: string | undefined): Blob {
  if (data instanceof Blob) return data;
  return new Blob([new Uint8Array(data)], type ? { type } : {});
}

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Discord's own short message only: never the request, its token, or the body beyond it. */
function apiError(response: Response, error: unknown, token: string): DiscordApiError {
  const body = error instanceof ProviderHttpError ? asRecord(parseJson(error.bodyText)) : null;
  const code = typeof body?.code === "number" ? body.code : undefined;
  const message = body && stringField(body, "message");
  const detail = message && !message.includes(token) ? message.slice(0, 200) : undefined;
  const bodyRetry =
    typeof body?.retry_after === "number" && body.retry_after > 0 ? body.retry_after : undefined;
  const headerMs =
    error instanceof ProviderHttpError
      ? error.retryAfterMs
      : parseRetryAfter(response.headers.get("retry-after"));
  const retryAfter = bodyRetry ?? (headerMs ? headerMs / 1000 : undefined);
  return new DiscordApiError(
    `Discord API error ${response.status}${detail ? `: ${detail}` : ""}`,
    response.status,
    code,
    retryAfter,
  );
}

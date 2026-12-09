import type { ConnectorTool } from "@rakazo/adapter-kit";

export const READ_QUEUE_TOOL = "read_queue";

/** The bot reads the messages its person queued in this chat, which it has not seen yet. */
export const readQueueTool: ConnectorTool = {
  name: READ_QUEUE_TOOL,
  description:
    "Read the messages the user queued in this chat for after your current turn, in the order they will arrive. Use it when asked what comes next; do not act on them before they arrive.",
  inputSchema: { type: "object", properties: {} },
};

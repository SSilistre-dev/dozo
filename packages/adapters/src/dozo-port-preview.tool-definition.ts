import type { ConnectorTool } from "@rakazo/adapter-kit";

export const PREVIEW_PORT_TOOL = "preview_port";

/** The person opens a web server the bot runs on its computer in their own browser. */
export const previewPortTool: ConnectorTool = {
  name: PREVIEW_PORT_TOOL,
  description:
    "Let the user open a web server running on your computer in their browser. Start the server in the background on 0.0.0.0, not 127.0.0.1, then call this with its port; the user opens it from your computer panel.",
  inputSchema: {
    type: "object",
    properties: {
      port: { type: "integer", minimum: 1024, maximum: 65535, description: "The server's port." },
    },
    required: ["port"],
  },
};

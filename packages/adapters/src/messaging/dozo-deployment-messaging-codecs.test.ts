import { describe, expect, it } from "vitest";
import { deploymentMessagingCodecs as upstreamCodecs } from "./deployment-messaging-codecs.js";
import { deploymentMessagingCodecs } from "./dozo-deployment-messaging-codecs.js";

describe("deployment messaging codecs", () => {
  it("keeps upstream's connections and adds Discord", () => {
    expect(deploymentMessagingCodecs.map(({ provider }) => provider)).toEqual([
      ...upstreamCodecs.map(({ provider }) => provider),
      "discord",
    ]);
  });
});

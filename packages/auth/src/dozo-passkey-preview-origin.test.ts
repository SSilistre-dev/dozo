import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { passkeyRelyingParty } from "./passkey.js";

// Port previews live under the app's own domain (`<label>.preview.example.com`), so a preview page
// may ask the browser for a passkey of the app's relying party (`example.com`). The server takes an
// answer only from the app's exact origin: one a preview started is refused, whatever it signed.
// The passkey library is the one the auth plugin runs, loaded from beside it.
const fromPlugin = createRequire(createRequire(import.meta.url).resolve("@better-auth/passkey"));
const { verifyAuthenticationResponse } = fromPlugin("@simplewebauthn/server") as {
  verifyAuthenticationResponse: (options: Record<string, unknown>) => Promise<unknown>;
};

const b64 = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");
const preview = "https://abcdefghijklmnopqrstuvwxyz.preview.example.com";

describe("a passkey sign-in a preview started", () => {
  it("has the app's domain as its relying party but only the app's own origin", () => {
    expect(passkeyRelyingParty("https://example.com")).toEqual({
      rpID: "example.com",
      origins: ["https://example.com"],
    });
  });

  it("is refused on its origin before anything else is checked", async () => {
    const party = passkeyRelyingParty("https://example.com")!;
    const challenge = b64("challenge");
    const verify = (origin: string) =>
      verifyAuthenticationResponse({
        response: {
          id: b64("credential"),
          rawId: b64("credential"),
          type: "public-key",
          clientExtensionResults: {},
          response: {
            clientDataJSON: b64(
              JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
            ),
            authenticatorData: b64(new Uint8Array(37)),
            signature: b64(new Uint8Array(64)),
          },
        },
        expectedChallenge: challenge,
        expectedOrigin: party.origins,
        expectedRPID: party.rpID,
        credential: { id: b64("credential"), publicKey: new Uint8Array(77), counter: 0 },
      });
    await expect(verify(preview)).rejects.toThrow(/origin/i);
    // The app's own origin gets past that check and fails later, on the made-up authenticator data.
    await expect(verify("https://example.com")).rejects.toThrow(/^(?![\s\S]*origin)/i);
  });
});

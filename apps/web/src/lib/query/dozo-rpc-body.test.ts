import { expect, it } from "vitest";
import { withBlobBody } from "./dozo-rpc-body";

const url = "http://127.0.0.1/rpc/artifacts/create";
const json = { "content-type": "application/json" };

it("sends a JSON body as a Blob with the same words, method and headers", async () => {
  const body = JSON.stringify({ json: { contentBase64: "a".repeat(1000) } });
  const sent = await withBlobBody(new Request(url, { method: "POST", body, headers: json }));
  expect(sent.method).toBe("POST");
  expect(sent.headers.get("content-type")).toBe("application/json");
  expect(await sent.text()).toBe(body);
});

it("leaves a keepalive request, one without a body and one that is no JSON as they are", async () => {
  const post = new Request(url, { method: "POST", body: "{}", headers: json });
  expect(await withBlobBody(post, true)).toBe(post);
  const get = new Request(url);
  expect(await withBlobBody(get)).toBe(get);
  const stream = new Request(url, {
    method: "POST",
    body: "data: 1\n\n",
    headers: { "content-type": "text/event-stream" },
  });
  expect(await withBlobBody(stream)).toBe(stream);
});

/**
 * A JSON request with its body read into a Blob first. The browser hands a Blob to the network as
 * it is, while it copies a text body on the page's main thread when the request is sent: a few
 * hundred milliseconds of a frozen page for an attachment of a few megabytes. A request that must
 * outlive the page (keepalive) and one without a JSON body are sent as they are.
 */
export async function withBlobBody(request: Request, keepalive?: boolean): Promise<Request> {
  if (keepalive || !request.body || request.headers.get("content-type") !== "application/json")
    return request;
  return new Request(request, { body: await request.blob() });
}

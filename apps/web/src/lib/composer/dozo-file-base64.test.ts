// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { readFileAsBase64 } from "./dozo-file-base64";

const file = new File([new Uint8Array([0, 1, 2, 250, 251, 252, 253])], "a.bin");
const expected = "AAEC+vv8/Q==";
const proto = Uint8Array.prototype as Uint8Array & { toBase64?: () => string };
const own = Object.getOwnPropertyDescriptor(proto, "toBase64");

afterEach(() => {
  if (own) Object.defineProperty(proto, "toBase64", own);
  else delete proto.toBase64;
});

it("encodes the bytes natively where the browser can", async () => {
  const toBase64 = vi.fn(function (this: Uint8Array) {
    return Buffer.from(this).toString("base64");
  });
  Object.defineProperty(proto, "toBase64", { value: toBase64, configurable: true, writable: true });
  expect(await readFileAsBase64(file)).toBe(expected);
  expect(toBase64).toHaveBeenCalledOnce();
});

it("reads a data URL where it cannot", async () => {
  delete proto.toBase64;
  expect(await readFileAsBase64(file)).toBe(expected);
});

import { describe, expect, it } from "vitest";
import {
  bufferedCommandOutputLimit,
  MAX_SANDBOX_SUCCESS_RESPONSE_BYTES,
} from "./dozo-sandbox-output-limit.js";

const MB = 1024 * 1024;

describe("bufferedCommandOutputLimit", () => {
  it("sits just above what the server accepts for a small upload limit", () => {
    expect(bufferedCommandOutputLimit(5 * MB)).toBeGreaterThan(MAX_SANDBOX_SUCCESS_RESPONSE_BYTES);
    expect(bufferedCommandOutputLimit(5 * MB)).toBeLessThanOrEqual(
      MAX_SANDBOX_SUCCESS_RESPONSE_BYTES + 2 * MB,
    );
  });

  it("holds the base64 form of the largest upload, which the server accepts for a read with a size", () => {
    const upload = 100 * MB;
    expect(bufferedCommandOutputLimit(upload)).toBeGreaterThan(Math.ceil(upload / 3) * 4 + 1024);
  });
});

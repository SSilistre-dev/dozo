import { describe, expect, it } from "vitest";
import { validateImportedArtifact } from "./dozo-import-artifact.js";

const refused = new Error("refused");
const refuse = () => refused;
const text = (value: string) => new TextEncoder().encode(value);

describe("an artifact in an account export", () => {
  it("passes when its bytes are its type", () => {
    expect(() =>
      validateImportedArtifact(
        "text/calendar",
        "a.ics",
        text("BEGIN:VCALENDAR\nEND:VCALENDAR\n"),
        refuse,
      ),
    ).not.toThrow();
    expect(() =>
      validateImportedArtifact("text/plain", "a.txt", text("<html>"), refuse),
    ).not.toThrow();
  });

  it("is refused as the import's own error when its bytes are something else", () => {
    expect(() =>
      validateImportedArtifact(
        "text/calendar",
        "a.ics",
        text("<!doctype html><script>1</script>"),
        refuse,
      ),
    ).toThrow(refused);
    expect(() =>
      validateImportedArtifact("application/gzip", "a.gz", text("not gzip"), refuse),
    ).toThrow(refused);
  });
});

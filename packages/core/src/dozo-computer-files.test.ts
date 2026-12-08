import { describe, expect, it } from "vitest";
import {
  COMPUTER_FILES_ROOT,
  computerFileChild,
  computerFileImageType,
  computerFileName,
  computerFileRows,
} from "./dozo-computer-files.js";

describe("a bot's file browser", () => {
  it("names a row by its last part, whatever form the computer listed it in", () => {
    expect(computerFileName("notes/today.md")).toBe("today.md");
    expect(computerFileName("/notes/")).toBe("notes");
    expect(computerFileName("README")).toBe("README");
  });

  it("puts an upload in the folder shown, the home itself without a prefix", () => {
    expect(computerFileChild(COMPUTER_FILES_ROOT, "a.txt")).toBe("a.txt");
    expect(computerFileChild("notes/", "a.txt")).toBe("notes/a.txt");
    expect(computerFileChild("/notes", "a.txt")).toBe("/notes/a.txt");
  });

  it("lists folders before files and hidden entries after the others", () => {
    const rows = computerFileRows([
      { path: "b.txt", kind: "file", size: 1 },
      { path: ".cache", kind: "dir", size: 0 },
      { path: ".env", kind: "file", size: 1 },
      { path: "a.txt", kind: "file", size: 1 },
      { path: "src", kind: "dir", size: 0 },
    ]);
    expect(rows.map((row) => row.path)).toEqual(["src", ".cache", "a.txt", "b.txt", ".env"]);
  });

  it("previews only the picture types every client draws as pictures", () => {
    expect(computerFileImageType("shots/Screen.PNG")).toBe("image/png");
    expect(computerFileImageType("photo.jpeg")).toBe("image/jpeg");
    expect(computerFileImageType("logo.svg")).toBeNull();
    expect(computerFileImageType(".png")).toBeNull();
    expect(computerFileImageType("Makefile")).toBeNull();
  });
});

// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./message-cards", () => ({ ArtifactImage: () => <img alt="one" /> }));
vi.mock("./image-gallery", () => ({ MessageImageRow: () => <img alt="row" /> }));

import { ArtifactImage, MessageImageRow } from "./dozo-pending-images";

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const target = { botId: "bot-1" };
const spinner = () => container.querySelector('[role="status"]');

it("puts the loading spinner over a picture still uploading, and only over that", () => {
  act(() => root.render(<ArtifactImage target={target} artifactId="pending:blob:x" name="a" />));
  expect(container.querySelector('img[alt="one"]')).not.toBeNull();
  expect(spinner()).not.toBeNull();
  act(() => root.render(<ArtifactImage target={target} artifactId="artifact-1" name="a" />));
  expect(spinner()).toBeNull();
});

it("puts the loading spinner over a row of pictures while one of them uploads", () => {
  const stored = { target, artifactId: "artifact-1", name: "a" };
  act(() =>
    root.render(<MessageImageRow images={[stored, { ...stored, artifactId: "pending:blob:y" }]} />),
  );
  expect(container.querySelector('img[alt="row"]')).not.toBeNull();
  expect(spinner()).not.toBeNull();
  act(() => root.render(<MessageImageRow images={[stored, stored]} />));
  expect(spinner()).toBeNull();
});

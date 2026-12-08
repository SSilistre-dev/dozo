/**
 * The folder a bot's file browser opens at. The server reads "." as the bot's own home, also on a
 * Team computer, where "/" would be the whole team's.
 */
export const COMPUTER_FILES_ROOT = ".";

type ComputerFileEntry = { path: string; kind: "file" | "dir"; size: number };

/** The last part of a path the computer listed: what a row and a download are named. */
export function computerFileName(path: string): string {
  return path.split("/").findLast(Boolean) ?? path;
}

/** Where a file named `name` goes inside `folder`. */
export function computerFileChild(folder: string, name: string): string {
  const parent = folder.replace(/\/+$/, "");
  return parent === COMPUTER_FILES_ROOT || !parent ? name : `${parent}/${name}`;
}

/** Folders first, then files, each by name, with hidden ones (a leading dot) after the rest. */
export function computerFileRows<T extends ComputerFileEntry>(entries: readonly T[]): T[] {
  const rank = (entry: T) =>
    (entry.kind === "dir" ? 0 : 2) + (computerFileName(entry.path).startsWith(".") ? 1 : 0);
  return [...entries].sort(
    (a, b) =>
      rank(a) - rank(b) || computerFileName(a.path).localeCompare(computerFileName(b.path)),
  );
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
};

/**
 * A picture's type, from its name, for a file previewed as a picture; null for every other file,
 * which previews as text (an SVG among them: it is text, and not every client draws one).
 */
export function computerFileImageType(path: string): string | null {
  const name = computerFileName(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

import type { BrowserSnapshotNode } from "@rakazo/adapter-kit";

// The page's accessibility tree as the bot reads it (see dozo-device-browser.ts).

interface AXValue {
  value?: unknown;
}
export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  properties?: Array<{ name: string; value?: AXValue }>;
  childIds?: string[];
  backendDOMNodeId?: number;
}

const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "switch",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "slider",
  "spinbutton",
  "listbox",
  "treeitem",
]);
const MAX_LINES = 800;
const MAX_TREE = 30_000;
const MAX_NAME = 200;

export const text = (value: unknown) =>
  (typeof value === "string" ? value : value == null ? "" : String(value))
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);

/** The page's accessibility tree as the bot reads it: controls with refs, headings and text. */
export function readAccessibilityTree(
  nodes: AXNode[],
  query?: string,
): { tree: string; elements: BrowserSnapshotNode[] } {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const parents = new Map<string, string>();
  for (const node of nodes)
    for (const child of node.childIds ?? []) parents.set(child, node.nodeId);
  const role = (node: AXNode) => text(node.role?.value);
  // Text inside a control or heading is already its name.
  const labelled = (node: AXNode) => {
    for (let id = parents.get(node.nodeId); id; id = parents.get(id)) {
      const parent = byId.get(id);
      if (
        parent &&
        !parent.ignored &&
        (INTERACTIVE.has(role(parent)) || role(parent) === "heading")
      )
        return true;
    }
    return false;
  };
  const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (line: string) =>
    !words.length || words.some((word) => line.toLowerCase().includes(word));
  const elements: BrowserSnapshotNode[] = [];
  const lines: string[] = [];
  for (const node of nodes) {
    if (node.ignored) continue;
    const kind = role(node);
    const name = text(node.name?.value);
    let line: string | undefined;
    if (INTERACTIVE.has(kind) && node.backendDOMNodeId !== undefined) {
      const ref = `e${node.backendDOMNodeId}`;
      const value = text(node.value?.value);
      const state = (node.properties ?? [])
        .filter(
          (property) =>
            ["checked", "disabled", "expanded", "selected"].includes(property.name) &&
            property.value?.value === true,
        )
        .map((property) => ` ${property.name}`)
        .join("");
      line = `- ${kind} ${JSON.stringify(name)} [${ref}]${value ? ` value=${JSON.stringify(value)}` : ""}${state}`;
      if (!matches(line)) continue;
      elements.push({ ref, role: kind, name, ...(value ? { value } : {}) });
    } else if (kind === "heading" && name) {
      line = `- heading ${JSON.stringify(name)}`;
    } else if (kind === "StaticText" && name && !labelled(node)) {
      line = `- text ${JSON.stringify(name)}`;
    }
    if (line && matches(line)) lines.push(line);
  }
  let tree = lines.length ? "" : "(no interactive elements)";
  let shown = 0;
  for (const line of lines) {
    if (shown === MAX_LINES || tree.length + line.length > MAX_TREE) {
      tree += "\n- (the page goes on: use browser_snapshot with a query to find more)";
      break;
    }
    tree += `${shown ? "\n" : ""}${line}`;
    shown += 1;
  }
  return { tree, elements };
}

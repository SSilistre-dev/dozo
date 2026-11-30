import { pollUntil } from "@rakazo/core";
import { hostSite } from "@rakazo/core/egress";
import { bestEffort } from "@rakazo/logging";
import type { AXNode } from "./dozo-device-browser-tree.js";
import { readAccessibilityTree, text } from "./dozo-device-browser-tree.js";

// Driving the bot's page through the computer's DevTools commands: loads, dialogs, the page's
// address and its accessibility tree, and the pointer and keys (see dozo-device-browser.ts).

export interface DeviceBrowserEvent {
  method: string;
  params?: Record<string, unknown>;
}
export type DeviceBrowserSend = (command: {
  method: string;
  params?: Record<string, unknown>;
}) => Promise<{ result?: unknown; events?: DeviceBrowserEvent[] }>;

const LOAD_WAIT_MS = 10_000;
const POLL_MS = 200;

/** A command's answer is an object of fields; anything else is read as an empty one. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A page's registrable domain, or "" when it has none. */
export function siteOf(url: string): string {
  return URL.canParse(url) ? (hostSite(new URL(url).hostname) ?? "") : "";
}

export class DeviceBrowserPage {
  protected loads = 0;
  private dialog: string | undefined;
  private notes: string[] = [];

  constructor(private readonly sendCommand: DeviceBrowserSend) {}

  /** One command, its events noted: loads, and dialogs (an alert is closed and reported). */
  protected async send(method: string, params?: Record<string, unknown>) {
    const answer = await this.sendCommand({ method, ...(params ? { params } : {}) });
    for (const event of answer.events ?? []) await this.observe(event);
    return isRecord(answer.result) ? answer.result : {};
  }

  private async observe(event: DeviceBrowserEvent) {
    if (event.method === "Page.loadEventFired") this.loads += 1;
    if (event.method === "Page.javascriptDialogClosed") this.dialog = undefined;
    if (event.method !== "Page.javascriptDialogOpening") return;
    const message = text(event.params?.message);
    if (event.params?.type === "alert") {
      await this.sendCommand({ method: "Page.handleJavaScriptDialog", params: { accept: true } });
      this.notes.push(`The page showed an alert, which was closed: ${JSON.stringify(message)}`);
    } else {
      this.dialog = message || "The page has a dialog open.";
    }
  }

  protected pageNotice() {
    const note = this.notes.splice(0).join(" ");
    return { ...(note ? { note } : {}), ...(this.dialog ? { dialog: this.dialog } : {}) };
  }

  protected async where(): Promise<{ url: string; title: string }> {
    const history = await this.send("Page.getNavigationHistory");
    const entries = Array.isArray(history.entries) ? history.entries : [];
    const current = entries[Number(history.currentIndex)] as
      | { url?: unknown; title?: unknown }
      | undefined;
    return { url: text(current?.url ?? ""), title: text(current?.title ?? "") };
  }

  /** Waits for a page load after `since` loads, asking cheaply; false when it did not come. */
  protected async loaded(since: number, signal?: AbortSignal): Promise<boolean> {
    let looks = 0;
    await pollUntil(
      async () => {
        // Every look after the first asks the page again, which is what carries its load event.
        if (looks++ > 0) await this.send("Page.getNavigationHistory");
        return this.loads > since || Boolean(this.dialog) || undefined;
      },
      { intervalMs: POLL_MS, timeoutMs: LOAD_WAIT_MS, signal, onTimeout: () => undefined },
    );
    return this.loads > since;
  }

  protected async page(query?: string) {
    const before = await this.where();
    if (this.dialog) return { ...before, tree: "", elements: [] };
    const result = await this.send("Accessibility.getFullAXTree");
    // The address is read again after the page: one that went to another site meanwhile (a
    // redirect, a clicked link) gives where it went and nothing of what was read.
    const where = await this.where();
    if (siteOf(where.url) !== siteOf(before.url)) return { ...where, tree: "", elements: [] };
    const nodes = Array.isArray(result.nodes) ? (result.nodes as AXNode[]) : [];
    return { ...where, ...readAccessibilityTree(nodes, query) };
  }

  /** The middle of an element on the screen, scrolled into view first. */
  protected async center(node: number): Promise<{ x: number; y: number }> {
    await bestEffort(
      "scroll an element of the user's browser into view",
      this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }),
    );
    const box = await this.send("DOM.getBoxModel", { backendNodeId: node });
    const quad = (box.model as { border?: number[] } | undefined)?.border ?? [];
    if (quad.length < 8) throw new Error("The element is not on the page.");
    return {
      x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
      y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
    };
  }

  protected async click(at: { x: number; y: number }, clickCount: number) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    for (const type of ["mousePressed", "mouseReleased"])
      await this.send("Input.dispatchMouseEvent", {
        type,
        x: at.x,
        y: at.y,
        button: "left",
        clickCount,
      });
  }

  protected async key(key: string, code: number) {
    await this.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      windowsVirtualKeyCode: code,
    });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code });
  }
}

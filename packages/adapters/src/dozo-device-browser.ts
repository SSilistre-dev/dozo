import { randomUUID } from "node:crypto";
import type {
  AdapterContext,
  BrowserActRequest,
  BrowserActResult,
  BrowserNavigateRequest,
  BrowserNavigateResult,
  BrowserProvider,
  BrowserSnapshotRequest,
  BrowserSnapshotResult,
  ComputerRef,
} from "@rakazo/adapter-kit";
import { abortableDelay, errorMessage, isRecord } from "@rakazo/core";
import type { DeviceBrowserSend } from "./dozo-device-browser-page.js";
import { DeviceBrowserPage, siteOf } from "./dozo-device-browser-page.js";
import type { DeviceFillField } from "./dozo-device-login.js";

/**
 * The bot's own browser on the user's computer, driven from here: the desktop app passes each
 * DevTools command on to the bot's page through its allowlist (`dozo/desktop/src/browser.rs`) and
 * answers with the result and the page events since the last answer. Everything the bot sees is
 * built here from the page's accessibility tree; no server script runs in the page and no cookie or
 * storage is read. Refs are the page's own node ids (`e<backendNodeId>`), stable while the
 * element lives.
 */

export type { DeviceBrowserEvent, DeviceBrowserSend } from "./dozo-device-browser-page.js";
export { readAccessibilityTree } from "./dozo-device-browser-tree.js";

/** What the browser asks the computer to fill from its password manager (`pageBrowserFillLogin`). */
export interface DeviceFill {
  ref: number;
  origin: string;
  handle: string;
  field: DeviceFillField;
}
/** Answers what the computer said; throws its error code when it refused. */
export type DeviceFillSend = (fill: DeviceFill) => Promise<unknown>;

const SETTLE_MS = 300;
export const MOVED_SITE =
  "The page moved to another site, so the rest was not done. Check the page and ask again.";
/** What the computer's password manager fill answered, in words for the bot: one sentence each. */
const DEVICE_FILL_ERRORS: Record<string, string> = {
  "passwords-off": "The password manager is turned off in the desktop app.",
  "passwords-unlinked": "This login is no longer linked in the desktop app. Link it there again.",
  "passwords-origin": "The page is not on the site this login is for, so nothing was filled.",
  "passwords-field": "This login cannot be typed into that field.",
  "passwords-denied": "The user did not allow this login to be filled on this site.",
  "passwords-locked":
    "The password manager is locked or did not approve. Ask the user to unlock it, then try again.",
  "passwords-failed": "The password manager could not give this login.",
};
/** Anything else it said is not quoted, since it could carry what the page or the manager showed. */
export const DEVICE_FILL_FAILED = "The user's computer could not fill this login.";
export const UNSUPPORTED_STEP =
  "This step is not available in the bot's browser on the user's computer yet.";

/** The computer refused a picture of the page (it holds a password it filled). */
export class PictureRefusedError extends Error {
  constructor() {
    super("passwords-screenshot");
    this.name = "PictureRefusedError";
  }
}
export const PICTURE_REFUSED_NOTE =
  "No picture of this page while a password the user's computer filled is on it; the text snapshot is complete.";

const GUARDED_UNKNOWN =
  "No confirmation from the desktop app. Do not retry the action. Ask the user to check the page and the app version.";
const DEVICE_FILL_KEY = "dozo-device-fill:";

/** Waits, and throws once the call was aborted. */
async function delay(ms: number, signal?: AbortSignal) {
  await abortableDelay(ms, signal);
  signal?.throwIfAborted();
}

/** The page node an element ref names, or undefined for one this browser never gave. */
export function refNode(ref: string | undefined): number | undefined {
  const match = /^e(\d{1,12})$/.exec(ref ?? "");
  return match ? Number(match[1]) : undefined;
}

export class DeviceBrowserProvider extends DeviceBrowserPage implements BrowserProvider {
  /** The site the next batch was approved for, when the caller knows it. */
  expectedSite: string | undefined;
  /** The login fills this run's tools planned, by the key their step carries in place of a value. */
  private readonly fills = new Map<string, { handle: string; field: DeviceFillField }>();

  constructor(
    sendCommand: DeviceBrowserSend,
    private readonly sendFill?: DeviceFillSend,
    private readonly guarded = false,
  ) {
    super(sendCommand);
  }

  /**
   * A step's text for a login the computer's password manager fills: a key of this browser's own,
   * used once, that stands for the handle and the field. The step carries it where a value would
   * go, so the model's call and the result hold nothing a page could echo.
   */
  planFill(fill: { handle: string; field: DeviceFillField }): string {
    const key = `${DEVICE_FILL_KEY}${randomUUID()}`;
    this.fills.set(key, fill);
    return key;
  }

  describe() {
    return {
      id: "device",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { page: true, refs: true, keyless: true },
    };
  }

  async navigate(
    _computer: ComputerRef,
    request: BrowserNavigateRequest,
    context: AdapterContext,
  ): Promise<BrowserNavigateResult> {
    const since = this.loads;
    const result = await this.send("Page.navigate", { url: request.url });
    if (typeof result.errorText === "string" && result.errorText) {
      return {
        url: request.url,
        title: "",
        error: `The page did not load: ${result.errorText}`,
        ...this.pageNotice(),
      };
    }
    const loaded = await this.loaded(since, context.signal);
    const page = await this.page();
    return { ...page, ...(loaded ? {} : { loading: true }), ...this.pageNotice() };
  }

  async snapshot(
    _computer: ComputerRef,
    request: BrowserSnapshotRequest,
    _context: AdapterContext,
  ): Promise<BrowserSnapshotResult> {
    const page = await this.page(request.query);
    return { ...page, ...this.pageNotice() };
  }

  async act(
    _computer: ComputerRef,
    request: BrowserActRequest,
    context: AdapterContext,
  ): Promise<BrowserActResult> {
    let completed = 0;
    let touched = false;
    // The batch acts on the site it was approved for: a step that would act on another (an earlier
    // click went there) stops it, so the next call is asked about the new site.
    const start = await this.where();
    const site = siteOf(start.url);
    const stop = async (error: string, uncertain: boolean): Promise<BrowserActResult> => {
      const page = await this.page().catch(() => ({ url: "", title: "" }));
      return { ok: false, completed, uncertain, ...page, error, ...this.pageNotice() };
    };
    // The page is another site's than the one approved (another thread's run moved it).
    if (this.expectedSite !== undefined && site !== this.expectedSite)
      return stop(MOVED_SITE, false);
    for (const step of request.actions) {
      context.signal.throwIfAborted();
      if (completed > 0 && siteOf((await this.where()).url) !== site)
        return stop(MOVED_SITE, false);
      if (step.kind !== "click" && step.kind !== "fill" && step.kind !== "type")
        return stop(UNSUPPORTED_STEP, false);
      const node = refNode(step.ref);
      if (node === undefined) return stop(`Unknown element ref ${String(step.ref)}.`, false);
      if (step.kind !== "click" && step.origin) {
        const { url } = await this.where();
        if (!URL.canParse(url) || new URL(url).origin !== step.origin)
          return stop("The page is not on the site this text is for.", false);
      }
      if (step.kind === "fill" && step.text.startsWith(DEVICE_FILL_KEY)) {
        // A key this browser gave and has not used: the login is filled on the computer itself.
        const planned = this.fills.get(step.text);
        this.fills.delete(step.text);
        if (!planned || !this.sendFill || !step.origin) return stop(UNSUPPORTED_STEP, false);
        const failed = await this.fillOnComputer(
          { ref: node, origin: step.origin, ...planned },
          context.signal,
        );
        if (failed) return stop(failed.error, failed.uncertain);
        touched = true;
        completed += 1;
        continue;
      }
      if (this.guarded) {
        // Only the selected computer sees this node. Never retry with raw mouse or key events,
        // including when an older desktop cannot check the page or the connection was lost.
        if (!site || site !== this.expectedSite) return stop(MOVED_SITE, false);
        try {
          await this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
          context.signal.throwIfAborted();
          const result = await this.send("Dozo.guardedAction", {
            kind: step.kind,
            backendNodeId: node,
            origin: new URL(start.url).origin,
            ...(step.kind === "click" ? {} : { text: step.text }),
          });
          if (result.applied !== true) {
            if (result.applied !== false || result.reason === "uncertain")
              return stop(GUARDED_UNKNOWN, true);
            return stop(
              result.reason === "payment"
                ? "A payment must be completed by the user."
                : "The computer could not verify that page control. Ask the user to handle it.",
              false,
            );
          }
        } catch {
          context.signal.throwIfAborted();
          return stop(GUARDED_UNKNOWN, true);
        }
        completed += 1;
        continue;
      }
      let at: { x: number; y: number };
      try {
        at = await this.center(node);
      } catch (error) {
        return stop(errorMessage(error), false);
      }
      try {
        touched = true;
        if (step.kind === "click") {
          await this.click(at, 1);
        } else {
          // Three clicks select a field's text, which what is typed then replaces.
          await this.click(at, 3);
          if (step.kind === "fill" && step.text) {
            await this.send("Input.insertText", { text: step.text });
          } else if (step.kind === "fill") {
            await this.key("Backspace", 8);
          } else {
            for (const character of step.text) {
              await this.send("Input.dispatchKeyEvent", {
                type: "keyDown",
                key: character,
                text: character,
              });
              await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: character });
            }
          }
        }
      } catch (error) {
        return stop(errorMessage(error), touched);
      }
      completed += 1;
    }
    // A click that starts a navigation gets a moment to show the next page.
    await delay(SETTLE_MS, context.signal);
    const page = await this.page();
    return { ok: true, completed, ...page, ...this.pageNotice() };
  }

  /** Asks the computer to fill; undefined when it did, else why not, in words for the bot. */
  private async fillOnComputer(
    fill: DeviceFill,
    signal: AbortSignal,
  ): Promise<{ error: string; uncertain: boolean } | undefined> {
    try {
      const answer = await this.sendFill!(fill);
      if (isRecord(answer) && answer.filled === true) return undefined;
    } catch (error) {
      signal.throwIfAborted();
      const code = errorMessage(error, "");
      const known = Object.hasOwn(DEVICE_FILL_ERRORS, code) ? DEVICE_FILL_ERRORS[code] : undefined;
      if (known) return { error: known, uncertain: false };
    }
    // The computer's own words are not quoted, and what it did is not known.
    return { error: DEVICE_FILL_FAILED, uncertain: true };
  }

  /**
   * The visible page as a JPEG, base64, for a model that can see; none when the page is on
   * another site than `site` once it was taken. Throws `PictureRefusedError` while the computer
   * holds back pictures of a page it filled a password into.
   */
  async screenshot(site?: string): Promise<string | undefined> {
    let shot: Record<string, unknown>;
    try {
      shot = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
    } catch (error) {
      if (error instanceof Error && error.message === "passwords-screenshot")
        throw new PictureRefusedError();
      throw error;
    }
    if (site !== undefined && siteOf((await this.where()).url) !== site) return undefined;
    return typeof shot.data === "string" ? shot.data : undefined;
  }
}

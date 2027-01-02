// @vitest-environment jsdom
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AvatarStudioPopover } from "./avatar-studio-popover";

it.each(["Save", "Close", "Dismiss"])(
  "keeps the last generated picture a studio draft until Save (%s)",
  async (action) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("Blob", (await import("node:buffer")).Blob);
    const image = "data:image/webp;base64,AAAA";
    let spent = false;
    vi.stubGlobal("fetch", async (request: Request) => {
      if (request.url.endsWith("/dozoAvatarGenerate/status")) {
        return Response.json({ json: { available: !spent, reason: spent ? "limit" : null } });
      }
      if (request.url.endsWith("/dozoAvatarGenerate/generate")) {
        spent = true;
        return Response.json({ json: { image } });
      }
      throw new Error("Unexpected request");
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const change = vi.fn();
    const find = (name: string) =>
      [...document.querySelectorAll("button")].find(
        (el) => el.textContent === name || el.getAttribute("aria-label") === name,
      );
    const click = async (name: string) => {
      const control = find(name);
      if (!control) throw new Error(`Missing ${name}`);
      await act(async () => control.click());
      await act(() => vi.dynamicImportSettled());
      await act(flush);
    };
    const selected = () => document.querySelector('[role="tab"][aria-selected="true"]');
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <AvatarStudioPopover value="#10B981" identity="demo-bot" onChange={change} />
          </QueryClientProvider>,
        ),
      );
      await click("Customize bot avatar");
      await click("Generate");
      const field = document.querySelector("textarea")!;
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        set?.call(field, "Sunrise");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        document
          .querySelector<HTMLButtonElement>('[data-testid="avatar-generate-submit"]')!
          .click(),
      );
      await act(flush);
      expect(find("Use")).toBeDefined();
      expect(find("Try again")).toBeUndefined();
      expect(selected()?.textContent).toBe("Generate");
      expect(find("Save")).toBeUndefined();
      if (action !== "Dismiss") {
        await click("Use");
        expect(selected()?.textContent).toBe("Bot");
        expect(document.activeElement).toBe(selected());
        expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(image);
      }
      expect(change).not.toHaveBeenCalled();
      await click(action === "Save" ? "Save" : "Close");
      if (action === "Save") {
        expect(change).toHaveBeenCalledExactlyOnceWith(image, undefined);
      } else {
        expect(change).not.toHaveBeenCalled();
        await click("Customize bot avatar");
        expect(selected()?.textContent).toBe("Bot");
        expect(find("Generate")).toBeUndefined();
        expect(document.querySelector(`img[src="${image}"]`)).toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

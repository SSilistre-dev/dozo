// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DozoInviteNote, inviteToken } from "./dozo-invite-note";

const TOKEN = "a".repeat(43);
const cleanups: Array<() => void> = [];

/** The auth page's frame as AuthFrame draws it: a surface, a form, its title and a field. */
function authPage() {
  const surface = document.createElement("div");
  surface.dataset.rakazoSurface = "auth";
  surface.innerHTML = '<form><div class="contents"><h1>Sign in</h1></div><input></form>';
  document.body.append(surface);
  cleanups.push(() => surface.remove());
  return surface;
}

async function render(next: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[`/sign-in?next=${encodeURIComponent(next)}`]}>
        <DozoInviteNote />
      </MemoryRouter>,
    ),
  );
  const unmount = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  cleanups.push(() => void unmount());
  return unmount;
}

function answer(status: number, body: unknown) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const note = () => document.querySelector("h1 + [data-dozo-invite]");

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

describe("the invite note on sign-in and sign-up", () => {
  it("says under the title which Space the link leads to and who sent it", async () => {
    const fetch = answer(200, { spaceName: "Personal", inviterName: "Ayşe" });
    authPage();
    await render(`/invite/${TOKEN}`);
    expect(fetch).toHaveBeenCalledWith(`/api/v1/dozo/invite-preview/${TOKEN}`, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    expect(note()?.textContent).toBe("Ayşe invited you to Personal");
  });

  it("follows the title to a later step and leaves with the page", async () => {
    answer(200, { spaceName: "Personal", inviterName: "Ayşe" });
    const first = authPage();
    const unmount = await render(`/invite/${TOKEN}`);
    first.remove();
    await act(async () => void authPage());
    expect(note()?.textContent).toBe("Ayşe invited you to Personal");
    await unmount();
    expect(note()).toBeNull();
  });

  it("adds nothing for a link that opens nothing", async () => {
    answer(404, { error: "Not found" });
    authPage();
    await render(`/invite/${TOKEN}`);
    expect(document.querySelector("[data-dozo-invite]")).toBeNull();
  });

  it("asks nothing on the way anywhere but an invite", async () => {
    const fetch = answer(200, { spaceName: "Personal", inviterName: "Ayşe" });
    authPage();
    await render("/app");
    expect(fetch).not.toHaveBeenCalled();
    expect(inviteToken("/join/abc")).toBeNull();
    expect(inviteToken(null)).toBeNull();
  });

  it("adds nothing when the page is left before the server answers", async () => {
    const reply = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => reply.promise),
    );
    authPage();
    const unmount = await render(`/invite/${TOKEN}`);
    await unmount();
    await act(async () =>
      reply.resolve(new Response(JSON.stringify({ spaceName: "Personal", inviterName: "Ayşe" }))),
    );
    expect(document.querySelector("[data-dozo-invite]")).toBeNull();
  });

  it("adds nothing when the server cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );
    authPage();
    await render(`/invite/${TOKEN}`);
    expect(document.querySelector("[data-dozo-invite]")).toBeNull();
  });
});

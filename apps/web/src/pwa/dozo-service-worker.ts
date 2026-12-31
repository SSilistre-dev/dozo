import type { ServiceWorkerScope } from "./service-worker";
import {
  SKIP_WAITING,
  installServiceWorker as upstreamInstallServiceWorker,
} from "./service-worker";

type FetchEvent = {
  request: Request;
  clientId?: string;
  resultingClientId?: string;
  respondWith(response: Promise<Response>): void;
  waitUntil(promise: Promise<unknown>): void;
};

/**
 * How long a request may go unanswered before a cached copy answers it instead. A request that
 * hangs (no answer, no error) would otherwise never reach the cache and leave the page blank.
 */
export const NETWORK_WAIT_MS = 4000;

/**
 * The scripts `index.html` runs before the app's code (the brand rule's head). A browser paints
 * nothing while the theme or the boot shell hangs, not even markup placed before it, and runs none
 * of the app while the deferred polyfills hang, so the worker keeps a copy of each and answers with
 * it when the network hangs, like a precached asset.
 */
export const BOOT_SCRIPTS = ["/theme.js", "/url-polyfills.js", "/dozo-boot.js"];

/** What upstream's navigation reads: never a waiting version, so it never waits for one. */
const NOTHING_WAITING = { waiting: null };

/**
 * The network's answer, or after `NETWORK_WAIT_MS` the copy `cached` finds, when there is one;
 * without a copy it keeps waiting for the network. A network failure rejects as before.
 */
export async function networkUnlessHung(
  scope: Pick<ServiceWorkerScope, "fetch">,
  request: Request,
  cached: () => Promise<Response | undefined>,
): Promise<Response> {
  // This classic worker cannot import a chunk shared with the page. Start the cache
  // lookup only if the network stalls, and let a faster network answer still win.
  const network = scope.fetch(request);
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => {
      void Promise.resolve()
        .then(cached)
        .then((copy) => resolve(copy ?? network), reject);
    }, NETWORK_WAIT_MS);
    void network.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Upstream's worker, except that hashed assets come from the network first, which the browser
 * answers from its HTTP cache, where the server marks them immutable: reading them from the
 * worker's cache first made every warm load slower. The worker's cache answers when the network
 * fails or hangs for `NETWORK_WAIT_MS`, and first for a page it opened from the cached shell while
 * offline. A navigation that hangs that long gets upstream's offline answer, the cached shell.
 * The head's own scripts are precached and answered the same way.
 *
 * Updates: upstream answers a navigation only after asking a waiting version to take over and
 * waiting up to 3 seconds for it, but that version cannot activate while this worker is still
 * handling the navigation, so every first page load after a deploy sat blank for those 3 seconds
 * and the planned reload never came. Here the navigation goes to the network at once and the
 * waiting version is asked to take over alongside (only with one window open, as upstream does);
 * it activates once the answer is done and takes over the open page without a reload.
 * The shell and the theme keep upstream's behaviour.
 */
export function installServiceWorker(
  scope: ServiceWorkerScope,
  precache: readonly string[],
  cacheName: string,
): void {
  const shellFiles = [...precache, ...BOOT_SCRIPTS.filter((path) => !precache.includes(path))];
  const precached = new Set(shellFiles);
  // Window clients whose navigation failed, so the cached shell was what they got.
  const offlinePages = new Set<string>();
  const navigations = new WeakMap<Request, string>();

  const shell = {
    location: scope.location,
    caches: scope.caches,
    clients: scope.clients,
    registration: NOTHING_WAITING,
    skipWaiting: () => scope.skipWaiting(),
    fetch: (request: Request) => {
      const page = navigations.get(request);
      const answer =
        request.mode === "navigate"
          ? // A hung navigation fails while a shell is cached, so upstream answers with that shell.
            networkUnlessHung(scope, request, async () => {
              if (await scope.caches.match("/")) throw new Error("navigation hung");
              return undefined;
            })
          : scope.fetch(request);
      return answer.catch((error: unknown) => {
        if (page) offlinePages.add(page);
        throw error;
      });
    },
    addEventListener: (type: string, listener: (event: never) => void) => {
      if (type !== "fetch") {
        scope.addEventListener(type as "install", listener as never);
        return;
      }
      scope.addEventListener("fetch", (event) => {
        const { request, clientId = "", resultingClientId = "" } = event as FetchEvent;
        if (request.mode === "navigate") {
          if (resultingClientId) navigations.set(request, resultingClientId);
          (event as FetchEvent).waitUntil(handOver());
        } else if (networkFirst(request) && !offlinePages.has(clientId)) {
          const cached = () => scope.caches.match(request);
          (event as FetchEvent).respondWith(
            networkUnlessHung(scope, request, cached).catch(async (error: unknown) => {
              const copy = await cached();
              if (copy) return copy;
              throw error;
            }),
          );
          return;
        }
        listener(event as never);
      });
    },
  };

  async function handOver(): Promise<void> {
    const waiting = scope.registration.waiting;
    if (!waiting) return;
    if ((await scope.clients.matchAll({ type: "window" })).length > 1) return;
    waiting.postMessage(SKIP_WAITING);
  }

  function networkFirst(request: Request): boolean {
    if (request.method !== "GET") return false;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) return false;
    return precached.has(url.pathname) || url.pathname.startsWith("/assets/");
  }

  upstreamInstallServiceWorker(shell as unknown as ServiceWorkerScope, shellFiles, cacheName);
}

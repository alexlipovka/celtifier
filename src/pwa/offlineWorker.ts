/** The parts of `ServiceWorkerGlobalScope` in use; its own lib clashes with the DOM one the app needs. */
export interface WorkerScope {
  readonly registration: { readonly scope: string };
  readonly caches: Pick<CacheStorage, "open" | "keys" | "delete" | "match">;
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
  addEventListener(type: "install" | "activate", handler: (event: LifecycleEvent) => void): void;
  addEventListener(type: "fetch", handler: (event: RequestEvent) => void): void;
  addEventListener(type: "message", handler: (event: { readonly data: unknown }) => void): void;
}

interface LifecycleEvent {
  waitUntil(work: Promise<unknown>): void;
}

interface RequestEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}

export interface Release {
  readonly version: string;
  /** Every file the app needs, relative to the worker's scope. */
  readonly files: readonly string[];
}

export const SKIP_WAITING_MESSAGE = "skip-waiting";

/** Cache storage is shared by every site on the origin, so only names with this prefix are ours. */
const CACHE_PREFIX = "celtifier-";

/** Serve `release` from a cache filled at install, so the whole app works offline after one visit. Help is online only. */
export function startOfflineWorker(scope: WorkerScope, release: Release): void {
  const cacheName = CACHE_PREFIX + release.version;
  const root = scope.registration.scope;
  const resolve = (file: string): string => new URL(file, root).href;
  const helpRoot = resolve("help");
  /** Entry marking a cache whose release has run, unlike one replaced while still waiting. */
  const usedMarkerUrl = resolve(".used");

  const store = async (cache: Cache, file: string): Promise<void> => {
    // The query gets past a CDN copy of the previous release's index.html.
    const response = await scope.fetch(`${resolve(file)}?v=${release.version}`, { cache: "reload" });
    if (!response.ok) {
      throw new Error(`Could not cache ${file} (${response.status})`);
    }
    // A fresh response, as the fetched one would give scripts the address with the query.
    const headers = { "content-type": response.headers.get("content-type") ?? "" };
    await cache.put(resolve(file), new Response(await response.blob(), { headers }));
  };

  const install = async (): Promise<void> => {
    try {
      const cache = await scope.caches.open(cacheName);
      await Promise.all(release.files.map((file) => store(cache, file)));
    } catch (err) {
      await scope.caches.delete(cacheName);
      throw err;
    }
  };

  const activate = async (): Promise<void> => {
    const others = (await scope.caches.keys()).filter((n) => n.startsWith(CACHE_PREFIX) && n !== cacheName);
    const used = await Promise.all(others.map(async (n) => (await scope.caches.open(n)).match(usedMarkerUrl)));
    // The previous release stays: other windows may still be running it and load its lazy chunks later.
    const previous = others.findLast((_, i) => used[i] !== undefined);
    await Promise.all(others.filter((n) => n !== previous).map((n) => scope.caches.delete(n)));
    await (await scope.caches.open(cacheName)).put(usedMarkerUrl, new Response());
    await scope.clients.claim();
  };

  const answer = async (request: Request, url: string): Promise<Response> => {
    const current = await scope.caches.open(cacheName);
    const cached = (await current.match(url)) ?? (await scope.caches.match(url));
    return cached ?? scope.fetch(request);
  };

  scope.addEventListener("install", (event) => event.waitUntil(install()));
  scope.addEventListener("activate", (event) => event.waitUntil(activate()));
  scope.addEventListener("message", (event) => {
    if (event.data === SKIP_WAITING_MESSAGE) {
      void scope.skipWaiting();
    }
  });
  scope.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = request.url.split(/[?#]/, 1)[0]!;
    if (request.method !== "GET" || !url.startsWith(root)) {
      return;
    }
    // Help is published apart from the app, and caches of releases that included it would answer with old pages.
    if (url === helpRoot || url.startsWith(`${helpRoot}/`)) {
      return;
    }
    event.respondWith(answer(request, url.endsWith("/") ? `${url}index.html` : url));
  });
}

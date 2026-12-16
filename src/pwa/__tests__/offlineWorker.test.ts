import { describe, expect, test } from "bun:test";
import { startOfflineWorker } from "../offlineWorker.ts";
import type { WorkerScope } from "../offlineWorker.ts";

const SCOPE = "https://example.test/celtifier/";

class FakeCache {
  readonly entries = new Map<string, Response>();

  async put(url: string, response: Response): Promise<void> {
    this.entries.set(url, response);
  }

  async match(request: Request | string): Promise<Response | undefined> {
    return this.entries.get(typeof request === "string" ? request : request.url)?.clone();
  }
}

/** One browser: its caches outlive the workers started in it, and `site` is what the server has now. */
function createBrowser(site: Record<string, string>) {
  const stores = new Map<string, FakeCache>();
  const browser = {
    site,
    online: true,
    stores,
    start(version: string, files: readonly string[]) {
      const handlers = new Map<string, (event: never) => void>();
      const calls: string[] = [];
      const scope: WorkerScope = {
        registration: { scope: SCOPE },
        caches: {
          open: async (name) => {
            const cache = stores.get(name) ?? new FakeCache();
            stores.set(name, cache);
            return cache as unknown as Cache;
          },
          keys: async () => [...stores.keys()],
          delete: async (name) => stores.delete(name),
          match: async (request) => {
            for (const cache of stores.values()) {
              const hit = await cache.match(request as Request);
              if (hit) return hit;
            }
            return undefined;
          },
        },
        clients: { claim: async () => void calls.push("claim") },
        skipWaiting: async () => void calls.push("skipWaiting"),
        fetch: async (input) => {
          if (!browser.online) throw new TypeError("offline");
          const url = new URL(input instanceof Request ? input.url : input);
          const body = browser.site[url.pathname.replace("/celtifier/", "")];
          return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
        },
        addEventListener: (type: string, handler: (event: never) => void) => void handlers.set(type, handler),
      };
      startOfflineWorker(scope, { version, files });

      const lifecycle = async (type: "install" | "activate"): Promise<void> => {
        let work: Promise<unknown> = Promise.resolve();
        handlers.get(type)!({ waitUntil: (p: Promise<unknown>) => void (work = p) } as never);
        await work;
      };
      return {
        calls,
        install: () => lifecycle("install"),
        activate: () => lifecycle("activate"),
        message: (data: unknown) => handlers.get("message")!({ data } as never),
        /** Body the worker answers with, or null when it leaves the request to the browser. */
        async request(path: string, options: { mode?: string; method?: string } = {}): Promise<string | null> {
          const url = new URL(path, SCOPE).href;
          const request = { url, method: options.method ?? "GET", mode: options.mode ?? "cors" };
          let answer: Promise<Response> | null = null;
          handlers.get("fetch")!({ request, respondWith: (r: Promise<Response>) => void (answer = r) } as never);
          return answer === null ? null : (await (answer as Promise<Response>)).text();
        },
      };
    },
  };
  return browser;
}

const V1 = { "index.html": "page 1", "app-1.js": "app 1", "view3d-1.js": "3d 1" };
const V2 = { "index.html": "page 2", "app-2.js": "app 2", "view3d-2.js": "3d 2" };
const V3 = { "index.html": "page 3", "app-3.js": "app 3", "view3d-3.js": "3d 3" };

describe("offline worker", () => {
  test("serves the page and never-opened chunks offline after the first install", async () => {
    const browser = createBrowser(V1);
    const worker = browser.start("1", Object.keys(V1));
    await worker.install();
    await worker.activate();
    browser.online = false;

    expect(await worker.request("./", { mode: "navigate" })).toBe("page 1");
    expect(await worker.request("./?from=home", { mode: "navigate" })).toBe("page 1");
    expect(await worker.request("index.html", { mode: "navigate" })).toBe("page 1");
    expect(await worker.request("view3d-1.js")).toBe("3d 1");
    expect(worker.calls).toEqual(["claim"]);
  });

  test("leaves help to the network, also when an older release has it cached", async () => {
    const site = { ...V1, "help/index.html": "old help", "help/help.css": "old style" };
    const browser = createBrowser(site);
    const first = browser.start("1", Object.keys(site));
    await first.install();
    await first.activate();
    browser.site = V2;
    const second = browser.start("2", Object.keys(V2));
    await second.install();
    await second.activate();

    expect(await second.request("help", { mode: "navigate" })).toBeNull();
    expect(await second.request("help/?from=studio", { mode: "navigate" })).toBeNull();
    expect(await second.request("help/help.css")).toBeNull();
  });

  test("leaves writes, other origins and other pages of the site to the network", async () => {
    const browser = createBrowser(V1);
    const worker = browser.start("1", Object.keys(V1));
    await worker.install();

    expect(await worker.request("app-1.js", { method: "POST" })).toBeNull();
    expect(await worker.request("https://other.test/app-1.js")).toBeNull();
    expect(await worker.request("/another-project/", { mode: "navigate" })).toBeNull();
  });

  test("fails the install and leaves no cache behind when a file is missing", async () => {
    const browser = createBrowser({ "index.html": "page 1" });
    const worker = browser.start("1", Object.keys(V1));

    await expect(worker.install()).rejects.toThrow("app-1.js");
    expect([...browser.stores.keys()]).toEqual([]);
  });

  test("waits for the page before taking over an open version", async () => {
    const browser = createBrowser(V2);
    const worker = browser.start("2", Object.keys(V2));
    await worker.install();
    expect(worker.calls).toEqual([]);

    worker.message("something else");
    expect(worker.calls).toEqual([]);
    worker.message("skip-waiting");
    expect(worker.calls).toEqual(["skipWaiting"]);
  });

  test("after an update serves the new page, and the previous version's chunks to windows still open on it", async () => {
    const browser = createBrowser(V1);
    const first = browser.start("1", Object.keys(V1));
    await first.install();
    await first.activate();
    browser.site = V2;
    const second = browser.start("2", Object.keys(V2));
    await second.install();
    await second.activate();
    browser.online = false;

    expect(await second.request("./", { mode: "navigate" })).toBe("page 2");
    expect(await second.request("view3d-1.js")).toBe("3d 1");
  });

  test("keeps the version windows were running when one downloaded after it was never used", async () => {
    const browser = createBrowser(V1);
    const first = browser.start("1", Object.keys(V1));
    await first.install();
    await first.activate();
    browser.site = V2;
    await browser.start("2", Object.keys(V2)).install();
    browser.site = V3;
    const third = browser.start("3", Object.keys(V3));
    await third.install();
    await third.activate();

    expect([...browser.stores.keys()]).toEqual(["celtifier-1", "celtifier-3"]);
  });

  test("drops versions older than the previous one but no other app's caches", async () => {
    const browser = createBrowser(V1);
    browser.stores.set("other-app", new FakeCache());
    for (const [version, site] of [["1", V1], ["2", V2], ["3", V3]] as const) {
      browser.site = site;
      const worker = browser.start(version, Object.keys(site));
      await worker.install();
      await worker.activate();
    }

    expect([...browser.stores.keys()]).toEqual(["other-app", "celtifier-2", "celtifier-3"]);
  });
});

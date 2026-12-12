import { describe, expect, test } from "bun:test";
import { registerOfflineWorker } from "../offlineClient.ts";
import type { AppUpdate } from "../offlineClient.ts";

type FakeWorker = EventTarget & { state: string; messages: unknown[]; postMessage(data: unknown): void };

function createWorker(state: string): FakeWorker {
  const messages: unknown[] = [];
  return Object.assign(new EventTarget(), { state, messages, postMessage: (data: unknown) => void messages.push(data) });
}

function createPage(initial: { active?: FakeWorker; waiting?: FakeWorker } = {}) {
  const registration = Object.assign(new EventTarget(), {
    active: initial.active ?? null,
    waiting: initial.waiting ?? null,
    installing: null as FakeWorker | null,
    updateChecks: 0,
    async update() {
      registration.updateChecks += 1;
      throw new TypeError("offline");
    },
  });
  const container = Object.assign(new EventTarget(), { register: async () => registration });
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const updates: AppUpdate[] = [];
  let reloads = 0;
  return {
    registration,
    container,
    doc,
    updates,
    reloads: () => reloads,
    register: () =>
      registerOfflineWorker({
        container: container as unknown as ServiceWorkerContainer,
        document: doc as unknown as Document,
        reload: () => void (reloads += 1),
        onUpdateReady: (update) => void updates.push(update),
      }),
    /** The browser finds a new worker and finishes installing it. */
    installNext(): FakeWorker {
      const worker = createWorker("installing");
      registration.installing = worker;
      registration.dispatchEvent(new Event("updatefound"));
      registration.installing = null;
      registration.waiting = worker;
      worker.state = "installed";
      worker.dispatchEvent(new Event("statechange"));
      return worker;
    },
  };
}

describe("offline client", () => {
  test("says nothing about the very first install", async () => {
    const page = createPage();
    await page.register();
    page.installNext();
    expect(page.updates).toHaveLength(0);
  });

  test("announces a new version, and reloads only once it has been applied and has taken over", async () => {
    const page = createPage({ active: createWorker("activated") });
    await page.register();
    const next = page.installNext();
    expect(page.updates).toHaveLength(1);
    expect(next.messages).toEqual([]);

    page.updates[0]!.apply();
    expect(next.messages).toEqual(["skip-waiting"]);
    expect(page.reloads()).toBe(0);
    page.container.dispatchEvent(new Event("controllerchange"));
    expect(page.reloads()).toBe(1);
  });

  test("announces a version that was already waiting when the page opened", async () => {
    const page = createPage({ active: createWorker("activated"), waiting: createWorker("installed") });
    await page.register();
    expect(page.updates).toHaveLength(1);
  });

  test("does not reload by itself when another window applies the update, then reloads at once on request", async () => {
    const page = createPage({ active: createWorker("activated") });
    await page.register();
    page.installNext();
    page.registration.waiting = null;
    page.container.dispatchEvent(new Event("controllerchange"));
    expect(page.reloads()).toBe(0);

    page.updates[0]!.apply();
    expect(page.reloads()).toBe(1);
  });

  test("looks for a new version each time the app comes back into view, also while offline", async () => {
    const page = createPage({ active: createWorker("activated") });
    await page.register();
    page.doc.visibilityState = "hidden";
    page.doc.dispatchEvent(new Event("visibilitychange"));
    expect(page.registration.updateChecks).toBe(0);
    page.doc.visibilityState = "visible";
    page.doc.dispatchEvent(new Event("visibilitychange"));
    expect(page.registration.updateChecks).toBe(1);
  });
});

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";
import type { DocumentAsset, DocumentAssets, ImageRaster } from "../core/index.ts";
import { decodePicture } from "./imageFile.ts";

export interface DecodedPicture {
  readonly picture: CanvasImageSource;
  /** A reduced copy of the pixels, which the Image generator reads. */
  readonly raster: ImageRaster;
}

/** The picture of an image layer. `picture` and `raster` are null until it is decoded, and stay null if it cannot be. */
export interface ImageAsset extends DocumentAsset {
  readonly id: string;
  readonly picture: CanvasImageSource | null;
  readonly raster: ImageRaster | null;
}

export interface StoredImageAsset extends DocumentAsset {
  readonly id: string;
}

/** Where pictures are kept between sessions; they are too large for the storage the document is saved in. */
export interface ImageAssetDatabase {
  getAll(): Promise<readonly StoredImageAsset[]>;
  put(asset: StoredImageAsset): Promise<void>;
  remove(id: string): Promise<void>;
}

export type PictureDecoder = (dataUrl: string) => Promise<DecodedPicture>;

export interface ImageAssetStoreState {
  readonly assets: Readonly<Record<string, ImageAsset>>;
  /** Load the pictures named in `usedIds` from `database` and drop the others from it. */
  open: (database: ImageAssetDatabase | null, usedIds: ReadonlySet<string>) => Promise<void>;
  /** Keep a picture and return its id, which is the same for the same picture. */
  add: (asset: DocumentAsset) => Promise<string>;
  /** Keep the pictures of an opened file under the ids the file gives them. */
  addAll: (assets: DocumentAssets) => Promise<void>;
  /** The pictures in a form that can be saved into a file. */
  toDocumentAssets: () => DocumentAssets;
}

export type ImageAssetStore = StoreApi<ImageAssetStoreState>;

/** FNV-1a over the text, run twice with different seeds to get 64 bits. */
function contentId(text: string): string {
  const hash = (seed: number): string => {
    let h = seed;
    for (let i = 0; i < text.length; i++) {
      h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  };
  return `asset-${hash(0x811c9dc5)}${hash(0x9747b28c)}`;
}

/** Create the store of image-layer pictures: apart from the document, so undo never copies them. */
export function createImageAssetStore(decode: PictureDecoder = decodePicture): ImageAssetStore {
  return createStore<ImageAssetStoreState>()((set, get) => {
    let database: ImageAssetDatabase | null = null;

    const keep = async (stored: StoredImageAsset, persist: boolean): Promise<void> => {
      if (get().assets[stored.id]?.dataUrl !== stored.dataUrl) {
        set({ assets: { ...get().assets, [stored.id]: { ...stored, picture: null, raster: null } } });
        if (persist) {
          // A picture that cannot be stored still works until the page is closed.
          database?.put(stored).catch(() => {});
        }
      }
      if (get().assets[stored.id]?.picture) {
        return;
      }
      const decoded = await decode(stored.dataUrl).catch(() => null);
      const current = get().assets[stored.id];
      if (decoded !== null && current?.dataUrl === stored.dataUrl) {
        set({ assets: { ...get().assets, [stored.id]: { ...current, ...decoded } } });
      }
    };

    return {
      assets: {},

      open: async (nextDatabase, usedIds) => {
        database = nextDatabase;
        const stored = await database?.getAll().catch(() => []) ?? [];
        await Promise.all(
          stored.map((asset) => (usedIds.has(asset.id) ? keep(asset, false) : database?.remove(asset.id).catch(() => {}))),
        );
      },

      add: async ({ name, dataUrl }) => {
        const id = contentId(dataUrl);
        await keep({ id, name, dataUrl }, true);
        return id;
      },

      addAll: async (assets) => {
        await Promise.all(Object.entries(assets).map(([id, asset]) => keep({ id, ...asset }, true)));
      },

      toDocumentAssets: () =>
        Object.fromEntries(Object.values(get().assets).map(({ id, name, dataUrl }) => [id, { name, dataUrl }])),
    };
  });
}

export const useImageAssetStore: ImageAssetStore = createImageAssetStore();

const DATABASE_NAME = "celtifier";
const ASSET_TABLE = "image-assets";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Browser database request failed"));
  });
}

/** The browser's IndexedDB as a picture store, or null where there is none. */
export function getBrowserImageAssetDatabase(): ImageAssetDatabase | null {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  let opened: Promise<IDBDatabase> | null = null;
  const table = async (mode: IDBTransactionMode): Promise<IDBObjectStore> => {
    opened ??= (() => {
      const open = indexedDB.open(DATABASE_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(ASSET_TABLE, { keyPath: "id" });
      return request(open);
    })();
    return (await opened).transaction(ASSET_TABLE, mode).objectStore(ASSET_TABLE);
  };
  return {
    getAll: async () => request<StoredImageAsset[]>((await table("readonly")).getAll()),
    put: async (asset) => void (await request((await table("readwrite")).put(asset))),
    remove: async (id) => void (await request((await table("readwrite")).delete(id))),
  };
}

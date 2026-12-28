import { translatableError } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";

import { randomUUID } from "./lib/utils";

// Background images are too large for the localStorage theme library, which keeps only their id.
const DATABASE_NAME = "t3code:theme-images";
const STORE_NAME = "images";
// Another tab may have stored an image its theme has not been saved with yet.
const PRUNE_MIN_AGE_MS = 60 * 60 * 1000;

export interface ThemeImage {
  readonly blob: Blob;
  readonly thumbnail: Blob;
}

interface StoredThemeImage extends ThemeImage {
  readonly savedAt: number;
}

/** Images picked in an open editor or import, which reach the disk only when a theme is saved. */
const drafts = new Map<string, ThemeImage>();
let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(STORE_NAME);
    });
    request.addEventListener("success", () => {
      const db = request.result;
      const forget = () => {
        database = undefined;
        db.close();
      };
      db.addEventListener("close", forget);
      db.addEventListener("versionchange", forget);
      resolve(db);
    });
    request.addEventListener("error", () => {
      database = undefined;
      reject(request.error);
    });
  }));
}

async function withStore<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A> | void,
): Promise<A | undefined> {
  const transaction = (await openDatabase()).transaction(STORE_NAME, mode);
  const request = use(transaction.objectStore(STORE_NAME));
  await new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () => reject(transaction.error));
    transaction.addEventListener("error", () => reject(transaction.error));
  });
  return request?.result;
}

export function holdThemeImage(image: ThemeImage): string {
  const id = randomUUID();
  drafts.set(id, image);
  return id;
}

export function dropHeldThemeImages(ids: Iterable<string>): void {
  for (const id of ids) drafts.delete(id);
}

export async function readThemeImage(id: string): Promise<ThemeImage | null> {
  const draft = drafts.get(id);
  if (draft) return draft;
  if (typeof indexedDB === "undefined") return null;
  try {
    const entry = (await withStore("readonly", (store) => store.get(id))) as
      | StoredThemeImage
      | undefined;
    return entry?.blob instanceof Blob ? entry : null;
  } catch {
    return null;
  }
}

/**
 * Writes held images to the disk. Call before saving the themes that name them. They stay held, so
 * a save that is undone can be tried again, until `dropHeldThemeImages`.
 */
export async function storeHeldThemeImages(ids: ReadonlyArray<string>): Promise<void> {
  const held = ids.flatMap((id) => {
    const image = drafts.get(id);
    return image ? [{ id, image }] : [];
  });
  if (held.length === 0) return;
  try {
    await withStore("readwrite", (store) => {
      for (const { id, image } of held) {
        const entry: StoredThemeImage = { ...image, savedAt: Date.now() };
        store.put(entry, id);
      }
    });
  } catch (cause) {
    throw Object.assign(
      translatableError(
        msg("The image could not be saved on this device. Free up some space and try again."),
      ),
      { cause },
    );
  }
}

/**
 * Frees the images `removedIds` names once no saved theme does, along with old leftovers. The check
 * waits a tick because a refused save restores the previous theme right after replacing it.
 * `readReferencedIds` returns null when the library cannot be read, which frees nothing.
 */
export function releaseThemeImages(
  removedIds: ReadonlyArray<string>,
  readReferencedIds: () => ReadonlySet<string> | null,
): void {
  if (removedIds.length === 0 || typeof indexedDB === "undefined") return;
  setTimeout(() => {
    const referenced = readReferencedIds();
    if (referenced === null) return;
    const removed = new Set(removedIds);
    const now = Date.now();
    void withStore("readwrite", (store) => {
      const request = store.openCursor();
      request.addEventListener("success", () => {
        const cursor = request.result;
        if (!cursor) return;
        const id = String(cursor.key);
        const { savedAt } = cursor.value as StoredThemeImage;
        if (!referenced.has(id) && (removed.has(id) || now - savedAt > PRUNE_MIN_AGE_MS)) {
          cursor.delete();
        }
        cursor.continue();
      });
    }).catch(() => undefined);
  }, 0);
}

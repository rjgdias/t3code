import type { ThreadImage } from "@t3tools/contracts/threadImages";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createThreadImagesEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      // Every visit asks again, and an open page keeps what it shows.
      staleTimeMs: 0,
      idleTtlMs: 30_000,
      label: "environment-data:thread-images:list",
      tag: WS_METHODS.threadImagesList,
    }),
  };
}

const AUTO_LOAD_FILE_BYTES = 1024 * 1024;
const AUTO_LOAD_PAGE_BYTES = 6 * 1024 * 1024;

/**
 * The images of a page that load without a click. Servers keep the original files only, so a page
 * has a budget that a remote connection can carry, and small images fill it first.
 */
export function threadImagesToLoad(
  images: ReadonlyArray<Pick<ThreadImage, "attachmentId" | "sizeBytes">>,
): ReadonlySet<string> {
  const loaded = new Set<string>();
  let left = AUTO_LOAD_PAGE_BYTES;
  for (const image of [...images].sort((one, other) => one.sizeBytes - other.sizeBytes)) {
    if (image.sizeBytes > Math.min(left, AUTO_LOAD_FILE_BYTES)) break;
    left -= image.sizeBytes;
    loaded.add(image.attachmentId);
  }
  return loaded;
}

import { useAtomValue } from "@effect/atom-react";
import { createThreadImagesEnvironmentAtoms } from "@t3tools/client-runtime/state/thread-images";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";

export const threadImagesEnvironment = createThreadImagesEnvironmentAtoms(connectionAtomRuntime);

export function useThreadImagesEnvironmentIds() {
  return useAtomValue(environmentSummaries.threadImagesEnvironmentIdsAtom);
}

export function useImagesSupported(): boolean {
  return useThreadImagesEnvironmentIds().length > 0;
}

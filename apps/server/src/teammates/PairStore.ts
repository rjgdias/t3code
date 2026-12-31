import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isMaestroPairOver, MaestroPair, PairVersion } from "@t3tools/contracts/maestroPair";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { type FactoryFile, factoryList, makeFactoryFile } from "./factoryFile.ts";

/** A pair, and what only the server may know of it. */
export const StoredPair = Schema.Struct({
  ...MaestroPair.fields,
  /** What the writers are sent. */
  text: Schema.String,
  /** What was asked for, for the reviewers. */
  instruction: Schema.String,
  /** The commit both start from. */
  baseCommit: Schema.NullOr(Schema.String),
  folders: Schema.Array(
    Schema.Struct({ version: PairVersion, path: Schema.String, branch: Schema.String }),
  ),
  /** One per reviewer, in the same order. New ones each round. */
  reviews: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      round: Schema.Int,
      letterA: PairVersion,
      /** The files of the versions it was given, by letter, to check what it cites. */
      letters: Schema.Array(Schema.Literals(["A", "B"])),
      folder: Schema.String,
      reminded: Schema.Boolean,
    }),
  ),
  /** Every conversation that works or worked on it without being told of the others. */
  blindThreads: Schema.Array(
    Schema.Struct({ threadId: ThreadId, as: Schema.Literals(["writer", "reviewer"]) }),
  ),
});
export type StoredPair = typeof StoredPair.Type;

export interface PairData {
  /** Oldest first. */
  readonly pairs: ReadonlyArray<StoredPair>;
}

export class PairStore extends Context.Service<PairStore, FactoryFile<PairData>>()(
  "t3/teammates/PairStore",
) {}

export const layer = Layer.effect(
  PairStore,
  makeFactoryFile("maestro-pairs", {
    pairs: factoryList(StoredPair, {
      idOf: ({ id }) => id,
      isOpen: (pair) => !isMaestroPairOver(pair),
      max: 40,
    }),
  }),
);

/** How a conversation takes part in a pair that still runs, if it does. */
export const blindRoleOf = (
  { pairs }: PairData,
  threadId: ThreadId,
): "writer" | "reviewer" | undefined => {
  for (const pair of pairs) {
    if (pair.kind !== "pair" || isMaestroPairOver(pair)) continue;
    const found = pair.blindThreads.find((entry) => entry.threadId === threadId);
    if (found !== undefined) return found.as;
  }
  return undefined;
};

/** Whether a conversation was made for a job in a folder of its own. */
export const worksAway = ({ pairs }: PairData, threadId: ThreadId): boolean =>
  pairs.some(({ blindThreads }) => blindThreads.some((entry) => entry.threadId === threadId));

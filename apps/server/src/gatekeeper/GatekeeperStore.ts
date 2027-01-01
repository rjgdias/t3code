import {
  GatekeeperBatch,
  GatekeeperChange,
  GatekeeperChangeId,
  GatekeeperCheckRecord,
  GatekeeperConfig,
  GatekeeperDelivery,
  isGatekeeperBatchOver,
} from "@t3tools/contracts/gatekeeper";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { type FactoryFile, factoryList, makeFactoryFile } from "../teammates/factoryFile.ts";

export const StoredChange = Schema.Struct({
  ...GatekeeperChange.fields,
  /** The author's own folder and branch. The gatekeeper only reads them. */
  folder: Schema.String,
  /** The commit other jobs were told to build on, and the one that stands for it here. */
  given: Schema.optionalKey(Schema.Struct({ commit: Schema.String, as: Schema.String })),
  /** Commits without older versions of what this was built on. A folder that merged one is rid of them. */
  apart: Schema.optionalKey(
    Schema.Array(Schema.Struct({ commit: Schema.String, ids: Schema.Array(GatekeeperChangeId) })),
  ),
  /** What the author is told, while it is theirs again. */
  returning: Schema.NullOr(Schema.Struct({ text: Schema.String })),
});
export type StoredChange = typeof StoredChange.Type;

export const StoredBatch = Schema.Struct({
  ...GatekeeperBatch.fields,
  /** The gatekeeper's own folder for it. */
  folder: Schema.String,
  /** The person asked to push once it is in. */
  thenPush: Schema.Boolean,
});
export type StoredBatch = typeof StoredBatch.Type;

export interface GatekeeperData {
  readonly configs: ReadonlyArray<GatekeeperConfig>;
  /** Oldest first, all of them. */
  readonly changes: ReadonlyArray<StoredChange>;
  readonly batches: ReadonlyArray<StoredBatch>;
  readonly deliveries: ReadonlyArray<GatekeeperDelivery>;
  /** One per project. */
  readonly checkRecords: ReadonlyArray<GatekeeperCheckRecord>;
}

export class GatekeeperStore extends Context.Service<
  GatekeeperStore,
  FactoryFile<GatekeeperData>
>()("t3/gatekeeper/GatekeeperStore") {}

const isOpenChange = ({ status }: StoredChange) => status !== "delivered" && status !== "discarded";

export const layer = Layer.effect(
  GatekeeperStore,
  makeFactoryFile("gatekeeper", {
    configs: factoryList(GatekeeperConfig, {
      idOf: ({ projectId }) => projectId,
      isOpen: () => true,
      max: 0,
    }),
    changes: factoryList(StoredChange, {
      idOf: ({ id }) => id,
      // Work built on one that is over still has to be told apart from it.
      isOpen: (change, all) =>
        isOpenChange(change) ||
        all.some((other) => isOpenChange(other) && other.needs?.some(({ id }) => id === change.id)),
      max: 60,
    }),
    batches: factoryList(StoredBatch, {
      idOf: ({ id }) => id,
      isOpen: (batch) => !isGatekeeperBatchOver(batch),
      max: 30,
    }),
    deliveries: factoryList(GatekeeperDelivery, {
      idOf: ({ id }) => id,
      isOpen: () => false,
      max: 200,
    }),
    checkRecords: factoryList(GatekeeperCheckRecord, {
      idOf: ({ id }) => id,
      isOpen: () => true,
      max: 0,
    }),
  }),
);

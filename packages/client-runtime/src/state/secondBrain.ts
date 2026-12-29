import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createSecondBrainEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const activity = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:second-brain:activity",
    tag: WS_METHODS.secondBrainSubscribe,
  });
  const activityAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(get(activity({ environmentId, input: {} })), () => null),
    ),
  );
  /** Raised when the user comes back to the app: another program can have changed the files. */
  const revisitAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const changesAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) => `${get(activityAtom(environmentId))?.generation}:${get(revisitAtom(environmentId))}`,
    ),
  );
  const live = {
    staleTimeMs: 0,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      changesAtom(environmentId),
  };
  const sync = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:second-brain:sync",
    tag: WS_METHODS.secondBrainSyncSubscribe,
  });
  const syncAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => AsyncResult.getOrElse(get(sync({ environmentId, input: {} })), () => null)),
  );
  const links = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial" as const,
      key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
    },
  };
  // One write at a time per environment, in the order the user asked for them.
  const writes = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial" as const,
      key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
    },
  };
  return {
    activityAtom,
    revisitAtom,
    sync,
    syncAtom,
    /** Repositories of the account this environment is signed in with. */
    syncRepositories: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:second-brain:sync-repositories",
      tag: WS_METHODS.secondBrainSyncRepositories,
    }),
    syncPreview: createEnvironmentRpcCommand(runtime, {
      ...links,
      label: "environment-data:second-brain:sync-preview",
      tag: WS_METHODS.secondBrainSyncPreview,
    }),
    syncConnect: createEnvironmentRpcCommand(runtime, {
      ...links,
      label: "environment-data:second-brain:sync-connect",
      tag: WS_METHODS.secondBrainSyncConnect,
    }),
    // Not in line with the others: unlinking must not wait for a sync that is going on.
    syncNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:second-brain:sync-now",
      tag: WS_METHODS.secondBrainSyncNow,
    }),
    syncDisconnect: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:second-brain:sync-disconnect",
      tag: WS_METHODS.secondBrainSyncDisconnect,
    }),
    syncRelease: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:second-brain:sync-release",
      tag: WS_METHODS.secondBrainSyncRelease,
    }),
    syncDismiss: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:second-brain:sync-dismiss",
      tag: WS_METHODS.secondBrainSyncDismiss,
    }),
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:status",
      tag: WS_METHODS.secondBrainStatus,
    }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:list",
      tag: WS_METHODS.secondBrainList,
    }),
    search: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      idleTtlMs: 30_000,
      label: "environment-data:second-brain:search",
      tag: WS_METHODS.secondBrainSearch,
    }),
    note: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:note",
      tag: WS_METHODS.secondBrainRead,
    }),
    tags: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:tags",
      tag: WS_METHODS.secondBrainTags,
    }),
    /** Read with `{ known: null }`. Every reader shares it, and it is sent again only when it changed. */
    graph: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:graph",
      tag: WS_METHODS.secondBrainGraph,
      execute: (_input, _emit, previous) => {
        const before = Option.getOrNull(previous);
        return request(WS_METHODS.secondBrainGraph, { known: before?.revision ?? null }).pipe(
          Effect.map((result) => (result.graph === null && before !== null ? before : result)),
        );
      },
    }),
    linkUpdates: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      idleTtlMs: 30_000,
      label: "environment-data:second-brain:link-updates",
      tag: WS_METHODS.secondBrainLinkUpdates,
    }),
    trash: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:trash",
      tag: WS_METHODS.secondBrainTrash,
    }),
    suggestions: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:suggestions",
      tag: WS_METHODS.secondBrainSuggestions,
    }),
    suggestion: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:suggestion",
      tag: WS_METHODS.secondBrainSuggestion,
    }),
    /** A teammate's notes, which every write to the notes folder can change. */
    teammateMemory: createEnvironmentRpcQueryAtomFamily(runtime, {
      ...live,
      label: "environment-data:second-brain:teammate-memory",
      tag: WS_METHODS.teammatesMemory,
    }),
    setMemoryArchived: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:set-memory-archived",
      tag: WS_METHODS.teammatesSetMemoryArchived,
    }),
    setFolder: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:set-folder",
      tag: WS_METHODS.secondBrainSetFolder,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:create",
      tag: WS_METHODS.secondBrainCreate,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:save",
      tag: WS_METHODS.secondBrainSave,
    }),
    rename: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:rename",
      tag: WS_METHODS.secondBrainRename,
    }),
    /** `linkUpdates` asked once, in line with the writes. */
    checkLinkUpdates: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:check-link-updates",
      tag: WS_METHODS.secondBrainLinkUpdates,
    }),
    relink: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:relink",
      tag: WS_METHODS.secondBrainRelink,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:delete",
      tag: WS_METHODS.secondBrainDelete,
    }),
    restore: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:restore",
      tag: WS_METHODS.secondBrainRestore,
    }),
    approve: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:approve",
      tag: WS_METHODS.secondBrainApprove,
    }),
    reject: createEnvironmentRpcCommand(runtime, {
      ...writes,
      label: "environment-data:second-brain:reject",
      tag: WS_METHODS.secondBrainReject,
    }),
  };
}

import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  buildTeammateCanvas,
  keepCanvasIdentity,
  type TeammateCanvas,
} from "@t3tools/client-runtime/teammate-canvas";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { environmentPresentations } from "./presentation";
import { environmentProjects } from "./projects";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import { environmentShell } from "./shell";
import { teammateListAtom, teammatesAtom } from "./teammates";
import { environmentThreadShells } from "./threads";

const NO_REQUESTS: ReadonlyArray<TeammateRequest> = [];

/** `outdated`: the server keeps teammates but cannot list the requests of a project. */
export type CanvasRequestsStatus = "outdated" | "loading" | "failed" | "ready";

const requestsAtom = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
  serverEnvironment.teammateCanvasRequestsLive({
    environmentId,
    input: projectId === null ? { all: true } : { projectId },
  });

const parseKey = (key: string) => JSON.parse(key) as [EnvironmentId, ProjectId | null];

const canvasRequestsAtom = Atom.family((key: string) => {
  const [environmentId, projectId] = parseKey(key);
  return Atom.make(
    (
      get,
    ): {
      readonly status: CanvasRequestsStatus;
      readonly requests: ReadonlyArray<TeammateRequest>;
    } => {
      const capabilities = get(environmentServerConfigsAtom).get(environmentId)?.environment
        .capabilities;
      // An older server would refuse the subscription.
      if (
        capabilities?.teammateCanvas !== true ||
        (projectId === null && capabilities.maestro !== true)
      ) {
        return { status: "outdated", requests: NO_REQUESTS };
      }
      const result = get(requestsAtom(environmentId, projectId));
      const requests = AsyncResult.getOrElse(result, () => null);
      return requests !== null
        ? { status: "ready", requests }
        : { status: result._tag === "Failure" ? "failed" : "loading", requests: NO_REQUESTS };
    },
  ).pipe(Atom.withLabel(`web-teammate-canvas-requests:${key}`));
});

const canvasAtom = Atom.family((key: string) => {
  const [environmentId, projectId] = parseKey(key);
  return Atom.make((get): TeammateCanvas => {
    const nowMs = Date.now();
    const hidden = get(environmentThreadShells.hiddenThreadKeysAtom);
    const threadShell = (threadId: ThreadId) => {
      const ref = scopeThreadRef(environmentId, threadId);
      return hidden.has(scopedThreadKey(ref))
        ? null
        : get(environmentThreadShells.quietThreadShellAtom(ref));
    };
    const next = buildTeammateCanvas({
      projectId,
      entries: get(teammatesAtom).filter((entry) => entry.environmentId === environmentId),
      requests: get(canvasRequestsAtom(key)).requests,
      connected: get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected",
      projectTitle: (id) =>
        get(environmentProjects.projectAtom(scopeProjectRef(environmentId, id)))?.title ?? null,
      threadShell,
      subagentsOf: (threadId) =>
        get(
          environmentThreadShells.descendantSubagentsAtom(scopeThreadRef(environmentId, threadId)),
        ).flatMap(({ id }) => threadShell(id) ?? []),
      nowMs,
    });
    if (next.nextExpiryAt !== null) {
      const timer = setTimeout(() => get.refreshSelf(), next.nextExpiryAt - nowMs + 1);
      get.addFinalizer(() => clearTimeout(timer));
    }
    return keepCanvasIdentity(Option.getOrNull(get.self<TeammateCanvas>()), next);
  }).pipe(Atom.withLabel(`web-teammate-canvas:${key}`));
});

/** Whether a missing project is really missing: every machine that may still answer has. */
const canvasProjectsReadyAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return false;
  return [...enabledEnvironmentIds(catalog)].every((environmentId) => {
    const phase = get(environmentPresentations.connectionPhaseAtom(environmentId));
    if (phase === "available" || phase === "connecting") return false;
    if (phase !== "connected") return true;
    const config = get(environmentServerConfigsAtom).get(environmentId);
    if (config === undefined) return false;
    if (config.environment.capabilities.teammates !== true) return true;
    return (
      get(environmentShell.hasSnapshotAtom(environmentId)) &&
      get(teammateListAtom(environmentId))._tag !== "Initial"
    );
  });
}).pipe(Atom.withLabel("web-teammate-canvas-projects-ready"));

export const useCanvasProjectsReady = () => useAtomValue(canvasProjectsReadyAtom);

export const useRetryTeammates = (environmentId: EnvironmentId) =>
  useAtomRefresh(teammateListAtom(environmentId));

export const useCanvasRequests = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
  useAtomValue(canvasRequestsAtom(JSON.stringify([environmentId, projectId])));

/** What the canvas of one project draws, or of all with null. Its subscription ends when the page closes. */
export function useTeammateCanvas(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const key = JSON.stringify([environmentId, projectId]);
  const { status, requests } = useAtomValue(canvasRequestsAtom(key));
  return {
    canvas: useAtomValue(canvasAtom(key)),
    status,
    requests,
    retry: useAtomRefresh(requestsAtom(environmentId, projectId)),
  };
}

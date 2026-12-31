import { codeProjectKey, pickCodeProject } from "@t3tools/client-runtime/state/project-code";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { useRouter } from "@tanstack/react-router";
import { mSource } from "gt-react";
import * as Schema from "effect/Schema";

import { useComposerDraftStore } from "../../composerDraftStore";
import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import { getClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../../sidebarProjectGrouping";
import { readProjects, readThreadShell } from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { parseCodeSearch } from "./codeSearch";

const LAST_PROJECT_KEY = "t3code:code:last-project";

export function rememberCodeProject(key: string) {
  try {
    setLocalStorageItem(LAST_PROJECT_KEY, key, Schema.String);
  } catch (error) {
    console.warn("Could not save the last project of the Code page.", error);
  }
}

function readLastCodeProject(): string | null {
  try {
    return getLocalStorageItem(LAST_PROJECT_KEY, Schema.String);
  } catch {
    return null;
  }
}

/**
 * The project to open the page on, read when it is asked for: the open thread leaves the address
 * as soon as the page opens. `current` is a project that is preferred over the others chosen.
 */
export function readCodeProject(input: {
  readonly current: string | null;
  readonly scopeKeys?: ReadonlyArray<string>;
  readonly projects?: ReadonlyArray<EnvironmentProject>;
}) {
  const projects = input.projects ?? readProjects();
  const settings = selectProjectGroupingSettings(getClientSettings());
  const { sidebarExcludedEnvironmentIds, sidebarProjectScopeKeys } = useUiStateStore.getState();
  const groups = buildSidebarProjectSnapshots(
    {
      projects,
      settings,
      excludedEnvironmentIds: new Set(sidebarExcludedEnvironmentIds),
      groupScratchProjects: true,
      primaryEnvironmentId: appAtomRegistry.get(primaryEnvironmentIdAtom),
      resolveEnvironmentLabel: () => null,
    },
    mSource,
  );
  const readable = appAtomRegistry.get(environmentSummaries.projectCodeEnvironmentIdsAtom);
  return pickCodeProject({
    projects,
    chosen: resolveSidebarProjectScope({
      groups,
      keys: input.scopeKeys ?? sidebarProjectScopeKeys,
      settings,
    }).scopedProjectKeys,
    openThread: input.current,
    lastSeen: readLastCodeProject(),
    canRead: (environmentId) => readable.includes(environmentId),
  });
}

/** How the sidebar and the palette reach the Code page. */
export function useOpenCodePage() {
  const router = useRouter();
  const readOpenProject = () => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    const thread =
      target === null
        ? null
        : target.kind === "server"
          ? readThreadShell(target.threadRef)
          : useComposerDraftStore.getState().getDraftSession(target.draftId);
    return thread == null
      ? null
      : codeProjectKey({ environmentId: thread.environmentId, id: thread.projectId });
  };
  return {
    open: () => {
      const project = readCodeProject({ current: readOpenProject() });
      void router.navigate({
        to: "/code",
        search: project === null ? {} : { env: project.environmentId, project: project.id },
      });
    },
    /** While the page is open, a project chosen in the sidebar is the one it shows. */
    follow: (scopeKeys: ReadonlyArray<string>) => {
      const { pathname, search } = router.state.location;
      if (scopeKeys.length === 0 || !/^\/code\/?$/.test(pathname)) return;
      const { env, project: shown, tab } = parseCodeSearch(search);
      const current = env === undefined || shown === undefined ? null : `${env}:${shown}`;
      const project = readCodeProject({ current, scopeKeys });
      if (project === null || codeProjectKey(project) === current) return;
      void router.navigate({
        to: "/code",
        search: { env: project.environmentId, project: project.id, tab },
      });
    },
  };
}

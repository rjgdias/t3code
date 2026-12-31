import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  createProjectCodeEnvironmentAtoms,
  joinCommitPages,
} from "@t3tools/client-runtime/state/project-code";
import { ProjectId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";

export const projectCodeEnvironment = createProjectCodeEnvironmentAtoms(connectionAtomRuntime);

export function useProjectCodeEnvironmentIds() {
  return useAtomValue(environmentSummaries.projectCodeEnvironmentIdsAtom);
}

const commitPagesAtom = Atom.family((key: string) => {
  const [environmentId, projectId, pageCount] = JSON.parse(key) as [EnvironmentId, string, number];
  return Atom.make((get) =>
    joinCommitPages(ProjectId.make(projectId), pageCount, (input) =>
      get(projectCodeEnvironment.commits({ environmentId, input })),
    ),
  ).pipe(Atom.withLabel("web-project-code-commits"));
});

/** The branch's history, read a page at a time. A page on its way leaves what was there. */
export function useCommitPages(environmentId: EnvironmentId, projectId: ProjectId) {
  const registry = useContext(RegistryContext);
  const [pageCount, setPageCount] = useState(1);
  const joined = useAtomValue(
    commitPagesAtom(JSON.stringify([environmentId, projectId, pageCount])),
  );
  const [kept, setKept] = useState(joined);
  if (joined.isComplete && kept !== joined) setKept(joined);
  const shown = joined.isComplete || !kept.isComplete ? joined : kept;
  const { failed } = joined;
  return {
    commits: shown.commits,
    hasMore: shown.nextCursor !== null,
    isLoaded: shown.isComplete,
    isLoading: !joined.isComplete && failed === null,
    hasFailed: failed !== null,
    loadMore: () => {
      if (failed === null) setPageCount(pageCount + 1);
      else registry.refresh(projectCodeEnvironment.commits({ environmentId, input: failed }));
    },
  };
}

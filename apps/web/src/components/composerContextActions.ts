import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TeammateId } from "@t3tools/contracts/teammate";
import { createContext, type MouseEvent } from "react";

export interface ComposerContextActions {
  environmentId: EnvironmentId | null;
  cwd?: string | undefined;
  projectId?: ProjectId | undefined;
  expandImage: (imageId: string) => void;
  expandVideo: (fileId: string) => void;
  openFile: (fileId: string) => void;
  retryFileUpload?: (fileId: string) => void;
  openMention: (path: string) => void;
  /** Teammates this message goes to. `look` is null for one that no longer exists. */
  teammates?:
    | ReadonlyMap<
        TeammateId,
        { readonly look: { readonly face: string; readonly color: string } | null }
      >
    | undefined;
  openPullRequest: (event: MouseEvent<HTMLElement>, url: string) => void;
}

export const ComposerContextActionsContext = createContext<ComposerContextActions>({
  environmentId: null,
  expandImage: () => {},
  expandVideo: () => {},
  openFile: () => {},
  openMention: () => {},
  openPullRequest: () => {},
});

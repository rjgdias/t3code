import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { TeammateEventPreviewResult } from "@t3tools/contracts/teammateEvents";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { CommandId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

import type { RoutineDraft } from "./teammateDraft";

/** Where the routines dialog opens. Without one it shows the list. */
export type RoutinesStart =
  | { readonly kind: "edit" | "history"; readonly taskId: ScheduledTaskId }
  | {
      readonly kind: "test";
      readonly taskId: ScheduledTaskId;
      /** The message to show. Null while it loads. */
      readonly preview: AtomCommandResult<TeammateEventPreviewResult, unknown> | null;
    }
  /** A routine that could not be saved with its new teammate. */
  | { readonly kind: "new"; readonly draft: RoutineDraft; readonly commandId: CommandId };

export type TeammateDialogRequest =
  | { readonly kind: "create"; readonly project?: ScopedProjectRef }
  | { readonly kind: "team"; readonly project?: ScopedProjectRef | undefined }
  | { readonly kind: "edit"; readonly key: string }
  | {
      readonly kind: "routines";
      readonly key: string;
      readonly start?: RoutinesStart;
      readonly closesWhenDone?: boolean;
    };

export const useTeammateDialog = create<{ readonly request: TeammateDialogRequest | null }>(() => ({
  request: null,
}));

export function openTeammateDialog(request: TeammateDialogRequest) {
  useTeammateDialog.setState({ request });
}

export function closeTeammateDialog(request: TeammateDialogRequest) {
  if (useTeammateDialog.getState().request === request) {
    useTeammateDialog.setState({ request: null });
  }
}

/** A new teammate starts on the project the person is looking at. */
export const projectOfThread = (
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | null | undefined,
): { readonly project?: ScopedProjectRef } =>
  thread ? { project: scopeProjectRef(thread.environmentId, thread.projectId) } : {};

/** For a link inside the dialog that leads away from it. */
export const closeOpenTeammateDialog = () => useTeammateDialog.setState({ request: null });

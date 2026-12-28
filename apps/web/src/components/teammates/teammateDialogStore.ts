import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

export type TeammateDialogRequest =
  | { readonly kind: "create"; readonly project?: ScopedProjectRef }
  | { readonly kind: "edit"; readonly key: string }
  | { readonly kind: "routines"; readonly key: string };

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

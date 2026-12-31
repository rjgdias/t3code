import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isGatekeeper } from "@t3tools/client-runtime/factory";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  isThreadWaitingForUser,
  nextWaitingThread,
  type TeammateEntry,
} from "@t3tools/client-runtime/state/teammates";
import { isMaestro } from "@t3tools/contracts/maestro";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type TeammateId, TeammateError } from "@t3tools/contracts/teammate";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { type M, msg, part, plural, useGT, useMessages } from "gt-react";

import { requestConfirmDialog } from "../../confirmDialog";
import { readProject } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readTeammates } from "../../state/teammates";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openTeammateDialog } from "./teammateDialogStore";

type Failure = Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>;

const isTeammateError = Schema.is(TeammateError);

const REASON_MESSAGES: Partial<Record<TeammateError["reason"], string>> = {
  "not-found": msg("This teammate no longer exists."),
  "changed-elsewhere": msg("This teammate changed since you opened it."),
  "too-many": msg("There is no room for another teammate. Delete one first."),
  "thread-not-allowed": msg("This thread cannot join a team."),
  "role-taken": msg("The project's team already has someone in this role."),
  "in-use": msg("This teammate was edited or used since it was created."),
  routines: msg("The routines could not be paused, so nothing was deleted."),
  storage: msg("The teammates file could not be saved."),
};

export function teammateFailureReason(failure: Failure): TeammateError["reason"] | null {
  const error = squashAtomCommandFailure(failure);
  return isTeammateError(error) ? error.reason : null;
}

export function teammateFailureMessage(failure: Failure, m: M): string {
  const reason = teammateFailureReason(failure);
  const known = reason === null ? undefined : REASON_MESSAGES[reason];
  return known === undefined ? atomCommandFailureMessage(failure, m) : m(known);
}

/** What the sidebar, the palette, Settings and thread menus do with an existing teammate. */
export function useTeammateActions() {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const openMainThread = useAtomCommand(serverEnvironment.openTeammateConversation, {
    reportFailure: false,
  });
  const saveTeammate = useAtomCommand(serverEnvironment.saveTeammate, { reportFailure: false });
  const deleteTeammate = useAtomCommand(serverEnvironment.deleteTeammate, { reportFailure: false });
  const setTeamThread = useAtomCommand(serverEnvironment.setTeammateTeamThread, {
    reportFailure: false,
  });

  const setTeammateLead = useAtomCommand(serverEnvironment.setTeammateLead, {
    reportFailure: false,
  });

  const reportFailure = (title: string, failure: Failure) => {
    if (isAtomCommandInterrupted(failure)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: teammateFailureMessage(failure, m),
      }),
    );
  };

  const showThread = (ref: ScopedThreadRef) =>
    router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  const openConversation = async (entry: TeammateEntry) => {
    const { environmentId, teammate, mainThread } = entry;
    if (isGatekeeper(teammate)) {
      await router.navigate({
        to: "/central",
        search: { environmentId, panel: "board", step: "deliver" },
      });
      return;
    }
    if (mainThread !== null && mainThread.archivedAt === null) {
      await showThread(scopeThreadRef(environmentId, mainThread.id));
      return;
    }
    const result = await openMainThread({ environmentId, input: { id: teammate.id } });
    if (result._tag === "Failure") {
      // Its project was removed, and the conversation with it. The form asks for another one.
      if (readProject({ environmentId, projectId: teammate.projectId }) === null) {
        openTeammateDialog({ kind: "edit", key: entry.key });
        return;
      }
      reportFailure(gt`Could not open the conversation`, result);
      return;
    }
    await showThread(scopeThreadRef(environmentId, result.value.threadId));
  };

  /** Its conversation, or the one made for a job when only that one waits for the user. */
  const openTeammate = async (entry: TeammateEntry) => {
    const [asked] = entry.waitingJobThreads;
    const mainWaits = entry.mainThread !== null && isThreadWaitingForUser(entry.mainThread);
    if (asked === undefined || mainWaits) await openConversation(entry);
    else await showThread(scopeThreadRef(entry.environmentId, asked.id));
  };

  const openNextWaiting = async (entries: ReadonlyArray<TeammateEntry>) => {
    const open = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    const thread = nextWaitingThread(
      entries,
      ({ environmentId, id }) => environmentId === open?.environmentId && id === open.threadId,
    );
    if (thread !== null) await showThread(scopeThreadRef(thread.environmentId, thread.id));
  };

  const saveHidden = async (entry: TeammateEntry, hidden: boolean) => {
    const { environmentId, teammate, mainThread } = entry;
    const result = await saveTeammate({
      environmentId,
      input: {
        id: teammate.id,
        expectedUpdatedAt: teammate.updatedAt,
        name: teammate.name,
        job: teammate.job,
        face: teammate.face,
        color: teammate.color,
        hidden,
        // The conversation may have moved on since the last edit; showing or hiding must not
        // take it back.
        projectId: mainThread?.projectId ?? teammate.projectId,
        modelSelection: mainThread?.modelSelection ?? teammate.modelSelection,
        runtimeMode: mainThread?.runtimeMode ?? "approval-required",
      },
    });
    if (result._tag === "Failure") {
      reportFailure(
        hidden ? gt`Could not hide the teammate` : gt`Could not show the teammate`,
        result,
      );
    }
  };

  const confirm = async (message: string, variant: "default" | "destructive") =>
    (await requestConfirmDialog(message, { variant })) ?? window.confirm(message);

  const hide = async (entry: TeammateEntry) => {
    const { name } = entry.teammate;
    const message = `${gt`Hide ${{ name }} from the sidebar?`}\n${gt`${{ name }} leaves the sidebar. The threads stay available and the routines keep running.`}`;
    if (await confirm(message, "default")) await saveHidden(entry, true);
  };

  /** `activeRoutines` is null while they are not loaded. */
  const remove = async (entry: TeammateEntry, activeRoutines: number | null) => {
    const { name } = entry.teammate;
    const consequences =
      activeRoutines === 0
        ? gt`The threads are kept.`
        : activeRoutines === null
          ? gt`The threads are kept. Any routines will be paused.`
          : gt`${plural({ count: activeRoutines }, { one: part`The threads are kept. ${{ count: activeRoutines }} routine will be paused.`, other: part`The threads are kept. ${{ count: activeRoutines }} routines will be paused.` })}`;
    const maestroNote = isMaestro(entry.teammate)
      ? `\n${gt`The other teammates stay. Jobs that already started go on, and those still waiting are not done.`}`
      : "";
    const { memoryFolder } = entry.teammate;
    const notes =
      memoryFolder === undefined
        ? ""
        : `\n${gt`Its notes stay in ${{ folder: memoryFolder }} in the Second Brain.`}`;
    if (
      !(await confirm(
        `${gt`Delete ${{ name }}?`}\n${consequences}${maestroNote}${notes}`,
        "destructive",
      ))
    )
      return;
    const result = await deleteTeammate({
      environmentId: entry.environmentId,
      input: { id: entry.teammate.id },
    });
    if (result._tag === "Failure") {
      reportFailure(gt`Could not delete the teammate`, result);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`${{ name }} was deleted`,
      description: gt`The threads are back in the thread list.`,
    });
  };

  /** Makes a teammate the lead of its project, in the place of any other, or takes that back. */
  const setLead = async ({ environmentId, teammate }: TeammateEntry, leads: boolean) => {
    const result = await setTeammateLead({
      environmentId,
      input: { projectId: teammate.projectId, teammateId: leads ? teammate.id : null },
    });
    if (result._tag === "Failure") reportFailure(gt`Could not change the project's lead`, result);
  };

  /** Hands a thread to a teammate, or takes it out of its team with null. Sends no message. */
  const moveThread = async (ref: ScopedThreadRef, teammateId: TeammateId | null) => {
    const nameOf = (id: TeammateId | null) =>
      readTeammates().find(
        (entry) => entry.environmentId === ref.environmentId && entry.teammate.id === id,
      )?.teammate.name ?? "";
    const result = await setTeamThread({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, teammateId },
    });
    if (result._tag === "Failure") {
      reportFailure(gt`Could not change the team`, result);
      return;
    }
    const { previousTeammateId } = result.value;
    if (previousTeammateId === teammateId) return;
    const undo = async () => {
      const undone = await setTeamThread({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, teammateId: previousTeammateId },
      });
      if (undone._tag === "Failure") reportFailure(gt`Could not change the team`, undone);
    };
    toastManager.add({
      type: "success",
      title:
        teammateId === null
          ? gt`Thread removed from ${{ name: nameOf(previousTeammateId) }}'s team`
          : gt`Thread added to ${{ name: nameOf(teammateId) }}'s team`,
      description: gt`No message was sent.`,
      actionProps: { children: gt`Undo`, onClick: () => void undo() },
    });
  };

  return {
    openConversation,
    openTeammate,
    openNextWaiting,
    hide,
    show: (entry: TeammateEntry) => saveHidden(entry, false),
    remove,
    setLead,
    moveThread,
  };
}

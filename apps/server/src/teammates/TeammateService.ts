import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isMaestro, MAESTRO_ROLE } from "@t3tools/contracts/maestro";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  MAX_TEAMMATES,
  type Teammate,
  type TeammateDeleteInput,
  type TeammateDeleteResult,
  TeammateError,
  type TeammateOpenConversationInput,
  type TeammateOpenConversationResult,
  type TeammateSaveInput,
  type TeammateSaveResult,
  type TeammateSetLeadInput,
  type TeammateSetLeadResult,
  type TeammateSetTeamThreadInput,
  type TeammateSetTeamThreadResult,
} from "@t3tools/contracts/teammate";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { GATEKEEPER_ROLE } from "@t3tools/contracts/gatekeeper";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as TeammateMemory from "./TeammateMemory.ts";
import * as TeammateStore from "./TeammateStore.ts";

/**
 * What a person does with their teammates. Agents get no method here: one could otherwise rewrite
 * the standing instructions that its own main thread, or another's, runs with.
 */
export class TeammateService extends Context.Service<
  TeammateService,
  {
    /** Creates the teammate with an empty main thread, or changes one. Starts no turn. */
    readonly save: (input: TeammateSaveInput) => Effect.Effect<TeammateSaveResult, TeammateError>;
    /**
     * Pauses its routines and forgets the teammate. Its notes stay, and so do its threads except
     * to undo a creation.
     */
    readonly delete: (
      input: TeammateDeleteInput,
    ) => Effect.Effect<TeammateDeleteResult, TeammateError>;
    /** Moves a thread between teams without sending it anything. */
    readonly setTeamThread: (
      input: TeammateSetTeamThreadInput,
    ) => Effect.Effect<TeammateSetTeamThreadResult, TeammateError>;
    /**
     * Creates or changes the one teammate that plans for the others. Its conversation belongs to
     * no project, because it works in none.
     */
    readonly saveMaestro: (
      input: Omit<TeammateSaveInput, "projectId" | "role" | "hidden" | "reuseMemory">,
    ) => Effect.Effect<TeammateSaveResult, TeammateError>;
    /** Gives a project its lead, in the place of any other. */
    readonly setLead: (
      input: TeammateSetLeadInput,
    ) => Effect.Effect<TeammateSetLeadResult, TeammateError>;
    /** The main thread, unarchived, or a new one when the user deleted it. */
    readonly openConversation: (
      input: TeammateOpenConversationInput,
    ) => Effect.Effect<TeammateOpenConversationResult, TeammateError>;
  }
>()("t3/teammates/TeammateService") {}

const refused = (fallback: string) => (cause: unknown) =>
  new TeammateError({
    reason: "thread-refused",
    message: userFacingDispatchErrorMessage(cause) ?? fallback,
    cause,
  });

const holdsInput = (teammate: Teammate, input: Omit<TeammateSaveInput, "role">) =>
  teammate.name === input.name &&
  teammate.job === input.job &&
  teammate.face === input.face &&
  teammate.color === input.color &&
  teammate.hidden === input.hidden &&
  teammate.projectId === input.projectId &&
  modelSelectionsEqual(teammate.modelSelection, input.modelSelection);

const findTeammate = (teammates: ReadonlyArray<Teammate>, id: Teammate["id"]) => {
  const teammate = teammates.find((candidate) => candidate.id === id);
  return teammate === undefined
    ? Effect.fail(
        new TeammateError({ reason: "not-found", message: "This teammate no longer exists." }),
      )
    : Effect.succeed(teammate);
};

const make = Effect.gen(function* () {
  const store = yield* TeammateStore.TeammateStore;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const workspaces = yield* ThreadWorkspaceService.ThreadWorkspaceService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const memory = yield* TeammateMemory.TeammateMemory;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const random = yield* SecureRandom.SecureRandom;
  // One change at a time, so two clients opening a deleted conversation do not make two threads.
  const lock = yield* Semaphore.make(1);

  const commandId = (operation: string) =>
    Effect.map(random.uuidV4(), (id) => CommandId.make(`teammate:${operation}:${id}`));
  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const readThread = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(refused("Could not read the teammate's thread.")));

  const createMainThread = Effect.fn("TeammateService.createMainThread")(function* (
    teammate: Pick<Teammate, "name" | "projectId" | "modelSelection">,
    runtimeMode: RuntimeMode,
  ) {
    const launched = yield* launches
      .launch({
        commandId: yield* commandId("conversation"),
        projectId: teammate.projectId,
        title: teammate.name,
        titleRenamed: true,
        modelSelection: teammate.modelSelection,
        runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.mapError(refused("Could not create the teammate's conversation.")));
    return launched.threadId;
  });

  /** Runs `save`, and takes back a main thread it was meant to record when it fails. */
  const recordMainThread = <A, E>(threadId: ThreadId, save: Effect.Effect<A, E>) =>
    save.pipe(
      Effect.tapError(() =>
        commandId("undo").pipe(
          Effect.flatMap((id) =>
            threads.dispatch({
              type: "thread.delete",
              commandId: id,
              threadId,
              onlyIfUnused: true,
            }),
          ),
          Effect.ignore({ log: true }),
        ),
      ),
    );

  /** What is saved: a person's input, or the Maestro's, whose role no client may name. */
  type SavedInput = Omit<TeammateSaveInput, "role"> & {
    readonly role?: TeammateSaveInput["role"] | typeof MAESTRO_ROLE;
  };

  const create = Effect.fn("TeammateService.create")(function* (input: SavedInput) {
    if ((yield* store.list).length >= MAX_TEAMMATES) {
      return yield* new TeammateError({
        reason: "too-many",
        message: `There are already ${MAX_TEAMMATES} teammates here. Delete one first.`,
      });
    }
    if (
      input.role !== undefined &&
      (yield* store.list).some(
        ({ role, projectId }) =>
          role === input.role && (role === MAESTRO_ROLE || projectId === input.projectId),
      )
    ) {
      return yield* new TeammateError({
        reason: "role-taken",
        message:
          input.role === MAESTRO_ROLE
            ? "There is already a Maestro here."
            : "This project's team already has someone for this.",
      });
    }
    const memoryFolder = yield* memory.folderForNew(input);
    const mainThreadId = yield* createMainThread(input, input.runtimeMode);
    const now = yield* nowIso;
    const teammate: Teammate = {
      id: input.id,
      name: input.name,
      job: input.job,
      face: input.face,
      color: input.color,
      hidden: input.hidden,
      projectId: input.projectId,
      modelSelection: input.modelSelection,
      mainThreadId,
      memoryFolder,
      ...(input.role === undefined ? {} : { role: input.role }),
      teamThreadIds: [],
      createdAt: now,
      updatedAt: now,
    };
    yield* recordMainThread(
      mainThreadId,
      store.modify((teammates) => Effect.succeed([undefined, [...teammates, teammate]] as const)),
    );
    return teammate;
  });

  /** Brings the main thread in line with an edit. The move goes first: it is refused most often. */
  const updateMainThread = Effect.fn("TeammateService.updateMainThread")(function* (
    thread: OrchestrationV2ThreadShell,
    previous: Teammate,
    input: Omit<TeammateSaveInput, "role">,
  ) {
    if (input.projectId !== thread.projectId) {
      yield* workspaces
        .moveWorkspace({
          threadId: thread.id,
          target: { type: "project", projectId: input.projectId },
        })
        .pipe(Effect.mapError(refused("Could not move the conversation to that project.")));
    }
    // A new teammate gets the mode its form shows. Later the mode is the thread's own.
    if (input.expectedUpdatedAt === undefined && input.runtimeMode !== thread.runtimeMode) {
      yield* threads
        .dispatch({
          type: "thread.runtime-mode.set",
          commandId: yield* commandId("mode"),
          threadId: thread.id,
          runtimeMode: input.runtimeMode,
        })
        .pipe(Effect.mapError(refused("Could not change the conversation's permission mode.")));
    }
    if (!modelSelectionsEqual(input.modelSelection, thread.modelSelection)) {
      yield* threads
        .dispatch({
          type: "thread.model-selection.set",
          commandId: yield* commandId("model"),
          threadId: thread.id,
          modelSelection: input.modelSelection,
        })
        .pipe(Effect.mapError(refused("Could not change the conversation's model.")));
    }
    // A title the user gave the thread since is theirs to keep.
    if (input.name !== previous.name && thread.title === previous.name) {
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: yield* commandId("rename"),
          threadId: thread.id,
          title: input.name,
        })
        .pipe(Effect.mapError(refused("Could not rename the conversation.")));
    }
  });

  const saveLocked = Effect.fn("TeammateService.save")(
    function* (input: SavedInput) {
      const existing = (yield* store.list).find(({ id }) => id === input.id);
      if (input.expectedUpdatedAt === undefined) {
        if (existing === undefined) return { teammate: yield* create(input) };
        // A repeated create, such as after a lost connection, finds the teammate it made.
        if (holdsInput(existing, input)) return { teammate: existing };
      }
      const previous = yield* findTeammate(yield* store.list, input.id);
      // One repeated with other values is an edit of what the first create made.
      if (previous.updatedAt !== (input.expectedUpdatedAt ?? previous.createdAt)) {
        return yield* new TeammateError({
          reason: "changed-elsewhere",
          message: "This teammate changed since you opened it. Review the current version.",
        });
      }
      if (isMaestro(previous) !== (input.role === MAESTRO_ROLE)) {
        return yield* new TeammateError({
          reason: "thread-not-allowed",
          message: isMaestro(previous)
            ? "Change the Maestro in its own form."
            : "This teammate is not the Maestro.",
        });
      }
      const thread = yield* readThread(previous.mainThreadId);
      if (thread !== null && thread.deletedAt === null) {
        yield* updateMainThread(thread, previous, input);
      }
      const now = yield* nowIso;
      const teammate = yield* store.modify((teammates) =>
        Effect.map(findTeammate(teammates, input.id), (current) => {
          const next: Teammate = {
            ...current,
            name: input.name,
            job: input.job,
            face: input.face,
            color: input.color,
            hidden: input.hidden,
            projectId: input.projectId,
            modelSelection: input.modelSelection,
            // A project keeps the lead it has when another one moves in.
            ...(current.leads === true &&
            input.projectId !== current.projectId &&
            teammates.some(
              ({ leads, projectId }) => leads === true && projectId === input.projectId,
            )
              ? { leads: false }
              : {}),
            // Always a new version, also for two edits within one clock tick.
            updatedAt:
              now > current.updatedAt
                ? now
                : DateTime.formatIso(
                    DateTime.add(DateTime.makeUnsafe(current.updatedAt), { milliseconds: 1 }),
                  ),
          };
          return [next, teammates.map((entry) => (entry.id === next.id ? next : entry))] as const;
        }),
      );
      return { teammate };
    },
    (effect) => lock.withPermit(effect),
  );

  const save: TeammateService["Service"]["save"] = (input) => saveLocked(input);

  const saveMaestro: TeammateService["Service"]["saveMaestro"] = Effect.fn(
    "TeammateService.saveMaestro",
  )(function* (input) {
    const existing = (yield* store.list).find(({ id }) => id === input.id);
    const projectId =
      existing?.projectId ??
      (yield* folders.ensureScratchProject.pipe(
        Effect.mapError(
          (cause) => new TeammateError({ reason: "thread-refused", message: cause.message, cause }),
        ),
      )).projectId;
    return yield* saveLocked({ ...input, projectId, hidden: false, role: MAESTRO_ROLE });
  });

  const setLead: TeammateService["Service"]["setLead"] = Effect.fn("TeammateService.setLead")(
    ({ projectId, teammateId }) =>
      store.modify(
        Effect.fnUntraced(function* (teammates: ReadonlyArray<Teammate>) {
          if (teammateId !== null) {
            const next = yield* findTeammate(teammates, teammateId);
            if (next.projectId !== projectId || isMaestro(next) || next.role === GATEKEEPER_ROLE) {
              return yield* new TeammateError({
                reason: "thread-not-allowed",
                message: "Only a teammate of the project can lead it.",
              });
            }
          }
          const previous = teammates.find(
            (teammate) => teammate.leads === true && teammate.projectId === projectId,
          );
          const result = { previousTeammateId: previous?.id ?? null };
          if (result.previousTeammateId === teammateId) return [result, teammates] as const;
          return [
            result,
            teammates.map((teammate) => {
              if (teammate.projectId !== projectId) return teammate;
              const leads = teammate.id === teammateId;
              // Written as false, not left out: the file keeps fields a teammate does not name.
              return leads === (teammate.leads ?? false) ? teammate : { ...teammate, leads };
            }),
          ] as const;
        }),
      ),
  );

  const remove: TeammateService["Service"]["delete"] = Effect.fn("TeammateService.delete")(
    function* ({ id, onlyIfUntouched }) {
      const teammate = yield* findTeammate(yield* store.list, id);
      const routineError = (cause: unknown) =>
        new TeammateError({
          reason: "routines",
          message: "Could not pause the teammate's routines, so it was not deleted.",
          cause,
        });
      const { tasks } = yield* scheduledTasks.list().pipe(Effect.mapError(routineError));
      const routines = tasks.filter(
        (task) => task.enabled && task.threadId === teammate.mainThreadId,
      );
      if (onlyIfUntouched !== undefined) {
        const inUse = (cause?: unknown) =>
          new TeammateError({
            reason: "in-use",
            message: `${teammate.name} was changed or used since, so it was kept.`,
            cause,
          });
        if (
          teammate.updatedAt !== onlyIfUntouched.updatedAt ||
          teammate.teamThreadIds.length > 0 ||
          tasks.some((task) => task.threadId === teammate.mainThreadId)
        ) {
          return yield* inUse();
        }
        const thread = yield* readThread(teammate.mainThreadId);
        if (thread !== null && thread.deletedAt === null) {
          yield* threads
            .dispatch({
              type: "thread.delete",
              commandId: yield* commandId("undo"),
              threadId: teammate.mainThreadId,
              onlyIfUnused: true,
            })
            .pipe(
              Effect.mapError(inUse),
              // A conversation used meanwhile is left alone, without an error.
              Effect.filterOrFail(({ storedEvents }) => storedEvents.length > 0, inUse),
            );
        }
      }
      yield* Effect.forEach(
        routines,
        (task) => scheduledTasks.setEnabled({ id: task.id, enabled: false }),
        { discard: true },
      ).pipe(Effect.mapError(routineError));
      yield* store.modify((teammates) =>
        Effect.succeed([undefined, teammates.filter((entry) => entry.id !== id)] as const),
      );
      return { id, pausedRoutines: routines.length };
    },
    (effect) => lock.withPermit(effect),
  );

  const setTeamThread: TeammateService["Service"]["setTeamThread"] = Effect.fn(
    "TeammateService.setTeamThread",
  )(function* ({ threadId, teammateId }) {
    if (teammateId !== null) {
      const thread = yield* readThread(threadId);
      // Subagents and side chats already have a place, under their parent.
      if (
        thread === null ||
        thread.deletedAt !== null ||
        thread.lineage.sideChat === true ||
        thread.lineage.relationshipToParent === "subagent"
      ) {
        return yield* new TeammateError({
          reason: "thread-not-allowed",
          message: "This thread cannot join a team.",
        });
      }
    }
    return yield* store.modify(
      Effect.fnUntraced(function* (teammates: ReadonlyArray<Teammate>) {
        if (teammateId !== null) {
          yield* findTeammate(teammates, teammateId);
          if (teammates.some(({ mainThreadId }) => mainThreadId === threadId)) {
            return yield* new TeammateError({
              reason: "thread-not-allowed",
              message: "A teammate's own conversation cannot join a team.",
            });
          }
        }
        const previous = teammates.find(({ teamThreadIds }) => teamThreadIds.includes(threadId));
        const result = { previousTeammateId: previous?.id ?? null };
        return [
          result,
          result.previousTeammateId === teammateId
            ? teammates
            : TeammateStore.assignTeamThread(teammates, threadId, teammateId),
        ] as const;
      }),
    );
  });

  const openConversation: TeammateService["Service"]["openConversation"] = Effect.fn(
    "TeammateService.openConversation",
  )(
    function* ({ id }) {
      const teammate = yield* findTeammate(yield* store.list, id);
      const thread = yield* readThread(teammate.mainThreadId);
      if (thread !== null && thread.deletedAt === null) {
        if (thread.archivedAt !== null) {
          yield* threads
            .dispatch({
              type: "thread.unarchive",
              commandId: yield* commandId("unarchive"),
              threadId: thread.id,
            })
            .pipe(Effect.mapError(refused("Could not unarchive the conversation.")));
        }
        return { threadId: thread.id };
      }
      // Without the deleted thread's mode to go by, the new one starts in the most careful one.
      const threadId = yield* createMainThread(
        teammate,
        thread?.runtimeMode ?? "approval-required",
      );
      yield* recordMainThread(
        threadId,
        store.modify((teammates) =>
          Effect.map(
            findTeammate(teammates, id),
            (current) =>
              [
                undefined,
                teammates.map((entry) =>
                  entry.id === id ? { ...current, mainThreadId: threadId } : entry,
                ),
              ] as const,
          ),
        ),
      );
      return { threadId };
    },
    (effect) => lock.withPermit(effect),
  );

  return TeammateService.of({
    save,
    saveMaestro,
    setLead,
    delete: remove,
    setTeamThread,
    openConversation,
  });
});

export const layer = Layer.effect(TeammateService, make);

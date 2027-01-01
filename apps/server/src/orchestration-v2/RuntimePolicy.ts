import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { managedRuntimeModeCeilingMessage } from "@t3tools/contracts/managedPolicy";
import { isMaestro } from "@t3tools/contracts/maestro";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isRuntimeModeAbove, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectRules from "../projectRules/ProjectRules.ts";
import * as GatekeeperStore from "../gatekeeper/GatekeeperStore.ts";
import { activeGate } from "../gatekeeper/gatekeeper.logic.ts";
import * as PairStore from "../teammates/PairStore.ts";
import * as MaestroStore from "../teammates/MaestroStore.ts";
import { isPlanJobOpen } from "../teammates/maestro.logic.ts";
import {
  awayWorkInstructions,
  maestroStandingInstructions,
  maestroStateInstructions,
  maestroWorkInstructions,
} from "../teammates/maestroInstructions.ts";
import * as TeammateMemory from "../teammates/TeammateMemory.ts";
import * as TeammateRequestStore from "../teammates/TeammateRequestStore.ts";
import * as TeammateStore from "../teammates/TeammateStore.ts";
import {
  teamThreadInstructions,
  teammateStandingInstructions,
} from "../teammates/standingInstructions.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

/**
 * A turn would start in a mode above the policy's ceiling. The orchestrator refuses those when
 * they are dispatched; this catches the ones it never saw, such as a run resumed after a restart
 * on a thread whose mode predates the policy.
 */
export class RuntimePolicyAboveCeilingError extends Schema.TaggedError<RuntimePolicyAboveCeilingError>()(
  "RuntimePolicyAboveCeilingError",
  {
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    return `${managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode)} Switch this thread's mode to continue.`;
  }
}

export const isRuntimePolicyAboveCeilingError = Schema.is(RuntimePolicyAboveCeilingError);

export const RuntimePolicyV2Error = Schema.Union([
  RuntimePolicyResolveError,
  RuntimePolicyAboveCeilingError,
]);
export type RuntimePolicyV2Error = typeof RuntimePolicyV2Error.Type;

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
    readonly includeWorkspace?: boolean;
  }) => Effect.Effect<ProviderAdapter.ProviderAdapterRuntimePolicy, RuntimePolicyV2Error>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "t3/orchestration-v2/RuntimePolicy/RuntimePolicyV2",
) {}

export function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : "approval-required";
}

const refuseAboveCeiling = (
  managedPolicy: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
  thread: OrchestrationV2AppThread,
) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return managedPolicy !== undefined &&
    maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(thread.runtimeMode, maxRuntimeMode)
    ? Effect.fail(
        new RuntimePolicyAboveCeilingError({
          threadId: thread.id,
          runtimeMode: thread.runtimeMode,
          maxRuntimeMode,
          organization: managedPolicy.organization,
        }),
      )
    : Effect.void;
};

/** Lays the policy's ceiling over another runtime policy, as `layerFromProjectStore` does. */
export const layerEnforcingCeiling: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ServerSettings.ServerSettingsService
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithinCeiling")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        return yield* base.resolve(input);
      }),
    });
  }),
);

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ServerSettings.ServerSettingsService
  | WorkspaceFolders.WorkspaceFolders
  | AgentSourceControlEnvironment.AgentSourceControlEnvironment
  | GatekeeperStore.GatekeeperStore
  | MaestroStore.MaestroStore
  | PairStore.PairStore
  | ProjectRules.ProjectRules
  | TeammateMemory.TeammateMemory
  | TeammateRequestStore.TeammateRequestStore
  | TeammateStore.TeammateStore
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const agentEnvironment = yield* AgentSourceControlEnvironment.AgentSourceControlEnvironment;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const teammates = yield* TeammateStore.TeammateStore;
    const teammateMemory = yield* TeammateMemory.TeammateMemory;
    const maestroStore = yield* MaestroStore.MaestroStore;
    const pairStore = yield* PairStore.PairStore;
    const gatekeeperStore = yield* GatekeeperStore.GatekeeperStore;
    const projectRules = yield* ProjectRules.ProjectRules;
    const teammateRequests = yield* TeammateRequestStore.TeammateRequestStore;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    // The same ceiling the orchestrator enforces, fixed for the server's life.
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const { managedPolicy } = serverSettings;
    const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const cwd =
          input.thread.worktreePath ??
          (yield* projects.get(input.thread.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimePolicyResolveError({
                  projectId: input.thread.projectId,
                  providerInstanceId: input.modelSelection.instanceId,
                  cause,
                }),
            ),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new RuntimePolicyResolveError({
                      projectId: input.thread.projectId,
                      providerInstanceId: input.modelSelection.instanceId,
                      cause: "Project not found.",
                    }),
                  ),
                onSome: (project) => Effect.succeed(project.workspaceRoot),
              }),
            ),
          ));
        const policy = {
          runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
          interactionMode: input.thread.interactionMode,
          cwd,
          ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
        };
        if (input.includeWorkspace === false)
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make(policy);
        // The turn can still run in its own cwd, as a single-folder thread does.
        const readWorkspace = workspaceFolders
          .forThread({
            projectId: input.thread.projectId,
            worktreePath: input.thread.worktreePath,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                Effect.as(undefined),
              ),
            ),
          );
        // A GitHub token set on the provider instance itself names who that agent is.
        const readEnvironment = serverSettings.getSettings.pipe(
          Effect.map((settings) =>
            (settings.providerInstances[input.modelSelection.instanceId]?.environment ?? []).some(
              (variable) => variable.name === "GH_TOKEN" || variable.name === "GITHUB_TOKEN",
            ),
          ),
          Effect.orElseSucceed(() => false),
          Effect.flatMap((instanceSetsToken) =>
            instanceSetsToken ? Effect.succeed({}) : agentEnvironment.forCheckout(cwd),
          ),
        );
        const [workspace, environment] = yield* Effect.all([readWorkspace, readEnvironment], {
          concurrency: 2,
        });
        const teammate = yield* teammates.findByThread(input.thread.id);
        const maestro = yield* maestroStore.read;
        const leadsMaestro =
          teammate !== undefined &&
          isMaestro(teammate) &&
          teammate.mainThreadId === input.thread.id;
        const maestroJobs =
          teammate === undefined
            ? []
            : (yield* teammateRequests.list).filter(
                (request) =>
                  isPlanJobOpen(request) &&
                  request.runs.some(({ person }) => person.teammateId === teammate.id),
              );
        const pairs = yield* pairStore.read;
        const away = teammate === undefined && PairStore.worksAway(pairs, input.thread.id);
        return ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          ...policy,
          ...(teammate === undefined
            ? away
              ? {
                  standingInstructions: [
                    {
                      id: "project_rules" as const,
                      text:
                        PairStore.trialRulesOf(pairs, input.thread.id) ??
                        (yield* projectRules.instructionsFor(input.thread.projectId)),
                    },
                    { id: "maestro" as const, text: awayWorkInstructions(maestro.preferences) },
                  ],
                }
              : {}
            : {
                standingInstructions: [
                  {
                    id: "teammate" as const,
                    text:
                      teammate.mainThreadId === input.thread.id
                        ? leadsMaestro
                          ? maestroStandingInstructions(teammate, maestro.preferences)
                          : teammateStandingInstructions(teammate)
                        : teamThreadInstructions(teammate),
                  },
                  {
                    id: "teammate_memory" as const,
                    text: yield* teammateMemory.instructionsFor(teammate),
                  },
                  {
                    id: "project_rules" as const,
                    text: yield* isMaestro(teammate)
                      ? projectRules.maestroInstructions
                      : projectRules.instructionsFor(input.thread.projectId),
                  },
                  ...(leadsMaestro || maestroJobs.length > 0
                    ? [
                        {
                          id: "maestro" as const,
                          text: leadsMaestro
                            ? maestroStateInstructions(maestro)
                            : maestroWorkInstructions(maestro.preferences, {
                                guardedBranch:
                                  activeGate(
                                    (yield* gatekeeperStore.read).configs,
                                    yield* teammates.list,
                                    teammate.projectId,
                                  )?.branch ?? null,
                                leads: teammate.leads === true,
                                answers: maestroJobs.some(
                                  ({ person }) => person.teammateId === teammate.id,
                                ),
                                helps: [
                                  ...new Set(
                                    maestroJobs.flatMap(({ person }) =>
                                      person.teammateId === teammate.id ? [] : [person.name],
                                    ),
                                  ),
                                ],
                              }),
                        },
                      ]
                    : []),
                ],
              }),
          ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
          ...(Object.keys(environment).length === 0 ? {} : { environment }),
        });
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) =>
              ProviderAdapter.ProviderAdapterRuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
            ),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}

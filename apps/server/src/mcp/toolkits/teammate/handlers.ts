import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { isMaestro, isMaestroPlanOpen, type MaestroError } from "@t3tools/contracts/maestro";
import type { FactoryError } from "@t3tools/contracts/factory";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProjectRulesError } from "@t3tools/contracts/projectRules";
import * as Effect from "effect/Effect";

import * as ProjectRulesService from "../../../projectRules/ProjectRulesService.ts";
import * as GatekeeperStore from "../../../gatekeeper/GatekeeperStore.ts";
import * as PlantedDefectsStore from "../../../gatekeeper/PlantedDefectsStore.ts";
import * as PairService from "../../../teammates/PairService.ts";
import * as RuleTrialService from "../../../teammates/RuleTrialService.ts";
import * as RuleTrialStore from "../../../teammates/RuleTrialStore.ts";
import { TEAM_GUIDE } from "../../../teammates/teamGuide.ts";
import * as TeamProposalService from "../../../teammates/TeamProposalService.ts";
import * as MaestroService from "../../../teammates/MaestroService.ts";
import * as TeammateMemory from "../../../teammates/TeammateMemory.ts";
import * as TeammateRequestService from "../../../teammates/TeammateRequestService.ts";
import * as TeammateStore from "../../../teammates/TeammateStore.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { callingThread, toNoteFailure } from "../secondBrain/noteAccess.ts";
import { TeammateToolkit } from "./tools.ts";

const JOB_PREVIEW_LENGTH = 300;
/** Ended plans the Maestro reads again. Its own conversation has the older ones. */
const ENDED_PLANS_SHOWN = 5;
const DELIVERIES_SHOWN = 20;
const TRIES_SHOWN = 5;

const teamFailure = ({ reason, message }: MaestroError | ProjectRulesError | FactoryError) =>
  new OrchestratorMcpFailure({
    code:
      reason === "not-allowed"
        ? "capability_denied"
        : reason === "work" || reason === "storage"
          ? "orchestration_error"
          : "invalid_request",
    message,
  });

const stateOf = (shell: OrchestrationV2ThreadShell | null) => {
  if (shell === null || shell.deletedAt !== null) return "unavailable" as const;
  if (shell.pendingRuntimeRequest !== null) return "waiting_for_user" as const;
  return shell.activeRunId === null ? ("idle" as const) : ("working" as const);
};

export const layer = McpToolAccess.toLayer(TeammateToolkit, {
  t3_teammate_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertNotLinked(caller, "read this environment's teammates");
      const teammates = yield* (yield* TeammateStore.TeammateStore).list;
      const rows = yield* Effect.forEach(teammates, (teammate) =>
        caller.threads.getThreadShell(teammate.mainThreadId).pipe(
          Effect.mapError(unavailable),
          Effect.map((shell) => {
            const job = Array.from(teammate.job);
            return {
              teammateId: teammate.id,
              name: teammate.name,
              job:
                job.length > JOB_PREVIEW_LENGTH
                  ? `${job.slice(0, JOB_PREVIEW_LENGTH - 1).join("")}…`
                  : teammate.job,
              projectId: shell?.projectId ?? teammate.projectId,
              mainThreadId: teammate.mainThreadId,
              link: McpInvocationContext.threadLinkFor(
                caller.scope,
                teammate.mainThreadId,
                teammate.name,
              ),
              state: stateOf(shell),
              ...(caller.scope.thread?.threadId === teammate.mainThreadId
                ? { isYou: true as const }
                : {}),
              ...(teammate.role === undefined ? {} : { role: teammate.role }),
              ...(teammate.leads === true ? { leads: true as const } : {}),
              ...(isMaestro(teammate) ? { isMaestro: true as const } : {}),
            };
          }),
        ),
      );
      return { teammates: rows };
    }),
  ),
  t3_memory_suggest: McpToolAccess.actsAsCaller(({ source, sourceDetail, ...input }) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const memory = yield* TeammateMemory.TeammateMemory;
      const { id } = yield* memory
        .suggest({
          ...input,
          source: { kind: source, ...(sourceDetail === undefined ? {} : { detail: sourceDetail }) },
          threadId: thread.id,
          threadTitle: thread.title,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "TeammateMemoryRefusedError"
              ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
              : toNoteFailure(error),
          ),
        );
      return {
        suggestionId: id,
        status: "Waiting for the user on this teammate's page. It is not remembered yet.",
      };
    }),
  ),
  t3_teammate_ask_decision: McpToolAccess.writes(({ summary }) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertNotLinked(caller, "pause this environment's teammates");
      const senderThreadId = caller.scope.thread?.threadId;
      if (senderThreadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a teammate's own agent can call this.",
        });
      }
      const requests = yield* TeammateRequestService.TeammateRequestService;
      yield* requests
        .askDecision({ senderThreadId, summary })
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "invalid_request", message }),
          ),
        );
      return { next: "The user was asked. Say where the work stands and end your turn." };
    }),
  ),
  t3_maestro_plan: McpToolAccess.actsAsCaller((draft) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const plan = yield* (yield* MaestroService.MaestroService)
        .propose(thread.id, draft)
        .pipe(Effect.mapError(teamFailure));
      const waits = plan.status === "pending";
      const single = plan.jobs.filter(
        ({ mode, modeReason }) => mode === undefined && modeReason !== undefined,
      );
      return {
        planId: plan.id,
        status: waits ? ("waits_for_approval" as const) : ("started" as const),
        jobs: plan.jobs.map(({ id, person, status }) => ({ id, teammate: person.name, status })),
        ...(single.length === 0
          ? {}
          : {
              withOne: `One teammate does ${single.map(({ id }) => id).join(", ")} instead of two. A pair needs \`programmer\`, \`programmer-2\`, \`reviewer\` and \`reviewer-2\` in the project's team, and a Git repository with a commit and without submodules or LFS. If someone is missing, say who, or propose them with \`t3_maestro_team_propose\`.`,
            }),
        next: waits
          ? "The user sees the plan with a button to start it. Nothing was sent yet. Introduce it in a sentence, without repeating the list, and end your turn."
          : "The jobs are on their way. Say so in a sentence and end your turn. T3 Code writes to you when something ends or needs a decision.",
      };
    }),
  ),
  t3_maestro_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const data = yield* (yield* MaestroService.MaestroService)
        .status(thread.id)
        .pipe(Effect.mapError(teamFailure));
      const ended = data.plans.filter((plan) => !isMaestroPlanOpen(plan));
      return {
        plans: [...data.plans.filter(isMaestroPlanOpen), ...ended.slice(-ENDED_PLANS_SHOWN)],
        waitingForUser: data.asks.flatMap(({ status, description }) =>
          status === "open" ? [description] : [],
        ),
        decisions: data.decisions.map(({ text }) => text),
        deliveries: (yield* (yield* GatekeeperStore.GatekeeperStore).read).changes
          .slice(-DELIVERIES_SHOWN)
          .map(({ title, projectId, status }) => ({ title, projectId, status })),
        plantedDefects: (yield* (yield* PlantedDefectsStore.PlantedDefectsStore).read).plantedRuns
          .slice(-TRIES_SHOWN)
          .map(({ projectId, status, defects }) => ({
            projectId,
            status,
            caught: defects.filter(({ outcome }) => outcome === "caught").length,
            missed: defects.flatMap(({ outcome, file, line }) =>
              outcome === "missed" ? [`${file}:${line}`] : [],
            ),
          })),
        ruleTrials: (yield* (yield* RuleTrialStore.RuleTrialStore).read).ruleTrials
          .slice(-TRIES_SHOWN)
          .map(({ projectId, rule, status, result }) => ({ projectId, rule, status, result })),
      };
    }),
  ),
  t3_maestro_decision: McpToolAccess.actsAsCaller(({ text }) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      yield* (yield* MaestroService.MaestroService)
        .recordDecision(thread.id, text)
        .pipe(Effect.mapError(teamFailure));
      return { saved: true as const };
    }),
  ),
  t3_maestro_ask: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      yield* (yield* MaestroService.MaestroService)
        .ask(thread.id, input)
        .pipe(Effect.mapError(teamFailure));
      return {
        next: "The user was asked. Do not do it yet, in any way. Say where the work stands and end your turn. The answer comes as a message.",
      };
    }),
  ),
  t3_maestro_team_propose: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const { id } = yield* (yield* TeamProposalService.TeamProposalService)
        .propose(thread.id, input)
        .pipe(Effect.mapError(teamFailure));
      return {
        proposalId: id,
        next: "The user sees the changes on a card. Nothing changed yet. Introduce them in a sentence, without repeating the list, and end your turn. T3 Code tells you what they decided.",
      };
    }),
  ),
  t3_maestro_team_guide: McpToolAccess.readsAsCaller(({ projectId }) =>
    Effect.gen(function* () {
      yield* callingThread;
      if (projectId === undefined) return { guide: TEAM_GUIDE };
      const models = yield* (yield* TeamProposalService.TeamProposalService)
        .models(projectId)
        .pipe(Effect.mapError(teamFailure));
      return { guide: TEAM_GUIDE, models };
    }),
  ),
  t3_blind_review_submit: McpToolAccess.actsAsCaller((draft) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      yield* (yield* PairService.PairService)
        .submitReview(thread.id, draft)
        .pipe(Effect.mapError(teamFailure));
      return { next: "Your review arrived. End your turn." };
    }),
  ),
  t3_project_rules_ask: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      yield* (yield* ProjectRulesService.ProjectRulesService)
        .ask(thread.id, input)
        .pipe(Effect.mapError(teamFailure));
      return {
        next: "The user sees the question. Do not ask it again or guess the answer. Say where the work stands and end your turn. The answer comes as a message.",
      };
    }),
  ),
  t3_project_rules_suggest: McpToolAccess.actsAsCaller(({ source, sourceDetail, ...input }) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      const { id } = yield* (yield* ProjectRulesService.ProjectRulesService)
        .suggest(thread.id, {
          ...input,
          source: { kind: source, ...(sourceDetail === undefined ? {} : { detail: sourceDetail }) },
          threadTitle: thread.title,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ProjectRulesError" ? teamFailure(error) : toNoteFailure(error),
          ),
        );
      return {
        suggestionId: id,
        status: "Waiting for the user, with the project's rules. It is not a rule yet.",
      };
    }),
  ),
  t3_rule_trial_suggest: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const thread = yield* callingThread;
      yield* (yield* RuleTrialService.RuleTrialService)
        .suggest(thread.id, input)
        .pipe(Effect.mapError(teamFailure));
      return { next: "It waits for the user, who may never start it. Go on without it." };
    }),
  ),
});

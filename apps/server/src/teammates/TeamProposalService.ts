import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryError } from "@t3tools/contracts/factory";
import { GATEKEEPER_ROLE } from "@t3tools/contracts/gatekeeper";
import { isMaestro } from "@t3tools/contracts/maestro";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  isTeamProposalOpen,
  TEAM_PROPOSAL_MAX_ITEMS,
  type TeamProposal,
  type TeamProposalDecideInput,
  TeamProposalId,
  type TeamProposalItem,
} from "@t3tools/contracts/teamProposal";
import {
  MAX_TEAMMATES,
  type Teammate,
  TEAMMATE_JOB_MAX_BYTES,
  teammateJobBytes,
  TeammateId,
  type TeammateRole,
} from "@t3tools/contracts/teammate";
import {
  findProviderModel,
  firstListedModel,
  isModelHidden,
  isProviderRunnable,
} from "@t3tools/shared/listedModels";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { startingRuntimeMode, TEAMMATE_ROLE_LOOKS } from "@t3tools/shared/teammateRole";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { replaceEntry } from "./factoryFile.ts";
import { cut, oneLine } from "./maestro.logic.ts";
import * as MaestroStore from "./MaestroStore.ts";
import * as TeammateService from "./TeammateService.ts";
import * as TeammateStore from "./TeammateStore.ts";
import * as TeamProposalStore from "./TeamProposalStore.ts";
import type { TeamProposalData } from "./TeamProposalStore.ts";

interface ProposedModel {
  readonly instanceId: ModelSelection["instanceId"];
  readonly model: string;
}

export type TeamChangeDraft =
  | {
      readonly action: "create";
      readonly name: string;
      readonly job: string;
      readonly role?: TeammateRole | undefined;
      readonly model?: ProposedModel | undefined;
      readonly lead?: boolean | undefined;
      readonly reason: string;
    }
  | {
      readonly action: "edit";
      readonly teammateId: TeammateId;
      readonly name?: string | undefined;
      readonly job?: string | undefined;
      readonly model?: ProposedModel | undefined;
      readonly reason: string;
    }
  | { readonly action: "remove"; readonly teammateId: TeammateId; readonly reason: string }
  | { readonly action: "set_lead"; readonly teammateId: TeammateId; readonly reason: string };

/**
 * Changes to a team that the Maestro may only propose. The person's answer is what applies them,
 * through the same service their own edits go through, and only while the team is still as it was
 * when they were proposed.
 */
export class TeamProposalService extends Context.Service<
  TeamProposalService,
  {
    /** For the Maestro's own agent. Takes the place of its waiting proposal for that project. */
    readonly propose: (
      callerThreadId: ThreadId,
      input: { readonly projectId: ProjectId; readonly changes: ReadonlyArray<TeamChangeDraft> },
    ) => Effect.Effect<TeamProposal, FactoryError>;
    /** The models a teammate of a project can run on now. */
    readonly models: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ProposedModel & { readonly name: string }>, FactoryError>;
    /** For people only: no agent tool reaches it. */
    readonly decide: (input: TeamProposalDecideInput) => Effect.Effect<void, FactoryError>;
  }
>()("t3/teammates/TeamProposalService") {}

const refuse = (reason: FactoryError["reason"], message: string) =>
  new FactoryError({ reason, message });
const personOf = ({ id, name, face, color }: Teammate) => ({ teammateId: id, name, face, color });
const valuesOf = ({ name, job, modelSelection }: Teammate) => ({ name, job, modelSelection });

const itemText = (item: TeamProposalItem) => {
  switch (item.kind) {
    case "create":
      return `create ${oneLine(item.after.name)}`;
    case "edit":
      return `change ${oneLine(item.person.name)}`;
    case "remove":
      return `remove ${oneLine(item.person.name)}`;
    case "set_lead":
      return `make ${oneLine(item.after.name)} the lead`;
  }
};

/** What the Maestro is told. Only what became of each item, so nothing is taken as an order. */
export function proposalNotice(proposal: TeamProposal): string {
  const team = `the team of "${oneLine(proposal.projectTitle)}"`;
  if (proposal.status === "refused") {
    return `The user said no to your proposal for ${team}. Nothing changed. Do not propose the same again unless they ask.`;
  }
  if (proposal.status === "stale") {
    return `Your proposal for ${team} was too old: ${proposal.staleReason ?? "the team changed in the meantime."} Nothing changed. Read the team again before you propose anything new.`;
  }
  const lines = proposal.items.map((item) => {
    const became =
      item.outcome === "applied"
        ? "done"
        : item.outcome === "dropped"
          ? "left out by the user"
          : `not done: ${oneLine(item.error ?? "it failed")}`;
    return `- ${itemText(item)}: ${became}`;
  });
  return `The user answered your proposal for ${team}. What holds now:\n${lines.join("\n")}\nThey may have changed names, jobs or models before saying yes, so read \`t3_teammate_list\` before you plan with it.`;
}

/** Why a proposal no longer fits the team, naming whoever changed. */
export function staleReason(
  proposal: Pick<TeamProposal, "projectId">,
  items: ReadonlyArray<TeamProposalItem>,
  teammates: ReadonlyArray<Teammate>,
): string | null {
  const byId = new Map(teammates.map((teammate) => [teammate.id, teammate]));
  const team = teammates.filter(({ projectId }) => projectId === proposal.projectId);
  for (const item of items) {
    switch (item.kind) {
      case "create":
        if (byId.has(item.teammateId)) break;
        if (item.role !== null && team.some(({ role }) => role === item.role)) {
          return `The team already has someone for ${oneLine(item.after.name)}'s role.`;
        }
        break;
      case "edit":
      case "remove": {
        const current = byId.get(item.person.teammateId);
        if (current === undefined) return `${oneLine(item.person.name)} is no longer in the team.`;
        if (current.updatedAt !== item.seenUpdatedAt || current.projectId !== proposal.projectId) {
          return `${oneLine(item.person.name)} changed after this proposal.`;
        }
        break;
      }
      case "set_lead": {
        const lead = team.find(({ leads }) => leads === true);
        if ((lead?.id ?? null) !== (item.before?.teammateId ?? null)) {
          return "The team's lead changed after this proposal.";
        }
        break;
      }
    }
  }
  return null;
}

const ORDER = { create: 0, edit: 1, set_lead: 2, remove: 3 } as const;

const make = Effect.gen(function* () {
  const store = yield* TeamProposalStore.TeamProposalStore;
  const maestroStore = yield* MaestroStore.MaestroStore;
  const teammateStore = yield* TeammateStore.TeammateStore;
  const teammates = yield* TeammateService.TeammateService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const failed = (message: string) => (cause: unknown) =>
    new FactoryError({ reason: "work", message, cause });
  const uuid = random.uuidV4().pipe(Effect.mapError(failed("Could not make an id.")));

  const setupOf = Effect.fn("TeamProposalService.setupOf")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project.")));
    if (Option.isNone(project)) {
      return yield* refuse(
        "invalid",
        `There is no project "${projectId}". Use an id from \`t3_project_list\`.`,
      );
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Could not read settings.")),
    );
    const resolved = resolveProjectSettings(current, projectId, project.value).settings;
    const source = { settings: current, providers: yield* providers.getProviders };
    return { title: project.value.title, resolved, source };
  });
  type Setup = Effect.Success<ReturnType<typeof setupOf>>;

  const listModels = ({ source }: Setup, projectId: ProjectId) =>
    source.providers.flatMap((provider) =>
      isProviderRunnable(source, projectId, provider)
        ? provider.models
            .filter(
              (model) => !model.isLegacy && !isModelHidden(source.settings, provider, model.slug),
            )
            .map((model) => ({
              instanceId: provider.instanceId,
              model: model.slug,
              name: model.name,
            }))
        : [],
    );

  const checkModel = Effect.fnUntraced(function* (
    setup: Setup,
    projectId: ProjectId,
    wanted: ModelSelection,
  ) {
    const provider = setup.source.providers.find(
      ({ instanceId }) => instanceId === wanted.instanceId,
    );
    const model = provider === undefined ? undefined : findProviderModel(provider, wanted.model);
    if (
      provider === undefined ||
      model === undefined ||
      !isProviderRunnable(setup.source, projectId, provider)
    ) {
      const ready = listModels(setup, projectId).map(
        ({ instanceId, model: slug }) => `${instanceId}/${slug}`,
      );
      return yield* refuse(
        "invalid",
        `The model ${wanted.instanceId}/${wanted.model} is not ready here. Ready: ${ready.slice(0, 40).join(", ") || "none"}.`,
      );
    }
    return provider;
  });

  const modeFor = (
    { resolved }: Setup,
    role: string | null,
    supported: ReadonlyArray<RuntimeMode> | undefined,
  ): RuntimeMode => {
    const wanted = startingRuntimeMode(role) ?? resolved.defaultRuntimeMode;
    return supported === undefined || supported.length === 0 || supported.includes(wanted)
      ? wanted
      : supported[0]!;
  };

  const countRoutines = (teammate: Teammate) =>
    scheduledTasks.list().pipe(
      Effect.map(
        ({ tasks }) =>
          tasks.filter((task) => task.enabled && task.threadId === teammate.mainThreadId).length,
      ),
      Effect.mapError(failed("Could not read the teammate's routines.")),
    );

  const propose: TeamProposalService["Service"]["propose"] = Effect.fn(
    "TeamProposalService.propose",
  )(function* (callerThreadId, { projectId, changes }) {
    const list = yield* teammateStore.list;
    if (list.find(isMaestro)?.mainThreadId !== callerThreadId) {
      return yield* refuse(
        "not-allowed",
        "Only the Maestro, in its own conversation, can propose changes to a team.",
      );
    }
    const invalid = (message: string) => refuse("invalid", message);
    if (changes.length === 0) return yield* invalid("Propose at least one change.");
    const setup = yield* setupOf(projectId);
    const team = list.filter(
      (teammate) => teammate.projectId === projectId && !isMaestro(teammate),
    );
    const touched = new Set<string>();
    const roles = new Set(team.flatMap(({ role }) => (role === undefined ? [] : [role])));
    const items: Array<TeamProposalItem> = [];
    const lead = team.find(({ leads }) => leads === true);
    let newLead: Extract<TeamProposalItem, { kind: "set_lead" }>["after"] | null = null;
    const guards = (role: string | null | undefined) => role === GATEKEEPER_ROLE;
    const setLead = Effect.fnUntraced(function* (
      after: NonNullable<typeof newLead>,
      reason: string,
    ) {
      if (newLead !== null) return yield* invalid("A project has one lead: name only one.");
      if (lead?.id === after.teammateId) {
        return yield* invalid(`${after.name} already leads this project.`);
      }
      newLead = after;
      items.push({
        id: String(items.length + 1),
        kind: "set_lead",
        reason,
        before: lead === undefined ? null : personOf(lead),
        after,
      });
    });
    const find = Effect.fnUntraced(function* (id: TeammateId) {
      const teammate = list.find((candidate) => candidate.id === id);
      if (teammate !== undefined && isMaestro(teammate)) {
        return yield* invalid("You cannot propose changes to yourself. Only the user changes you.");
      }
      if (teammate === undefined || teammate.projectId !== projectId) {
        return yield* invalid(
          `There is no teammate "${id}" in "${setup.title}". Its teammates: ${team.map((member) => `${member.name} (${member.id})`).join(", ") || "none"}.`,
        );
      }
      return teammate;
    });
    const checkJob = (job: string) =>
      teammateJobBytes(job) > TEAMMATE_JOB_MAX_BYTES
        ? Effect.fail(invalid(`A job can take at most ${TEAMMATE_JOB_MAX_BYTES} bytes.`))
        : Effect.void;
    for (const change of changes) {
      const reason = oneLine(change.reason);
      const id = String(items.length + 1);
      if (change.action !== "create" && change.action !== "set_lead") {
        if (touched.has(change.teammateId)) {
          return yield* invalid("Name each teammate in one change only.");
        }
        touched.add(change.teammateId);
      }
      switch (change.action) {
        case "create": {
          const role = change.role ?? null;
          if (role !== null && roles.has(role)) {
            return yield* invalid(`"${setup.title}" already has someone for the role ${role}.`);
          }
          if (role !== null) roles.add(role);
          yield* checkJob(change.job);
          const like = team.find((teammate) => teammate.role === role?.replace("-2", ""));
          const modelSelection =
            change.model ??
            setup.resolved.defaultModelSelection ??
            like?.modelSelection ??
            firstListedModel(setup.source, projectId, null);
          if (modelSelection === null) {
            return yield* invalid("No model is ready in this project.");
          }
          const provider = yield* checkModel(setup, projectId, modelSelection);
          const looks = TEAMMATE_ROLE_LOOKS[change.role ?? "programmer"];
          const teammateId = TeammateId.make(yield* uuid);
          items.push({
            id,
            kind: "create",
            reason,
            teammateId,
            role,
            after: { name: change.name.trim(), job: change.job.trim(), modelSelection },
            ...looks,
            runtimeMode: modeFor(setup, role, provider.supportedRuntimeModes),
          });
          if (change.lead === true && guards(role)) {
            return yield* invalid("The gatekeeper only delivers: it cannot lead.");
          }
          if (change.lead === true) {
            yield* setLead({ teammateId, name: change.name.trim(), ...looks }, reason);
          }
          break;
        }
        case "edit": {
          const teammate = yield* find(change.teammateId);
          const before = valuesOf(teammate);
          if (change.model !== undefined) yield* checkModel(setup, projectId, change.model);
          if (change.job !== undefined) yield* checkJob(change.job);
          const after = {
            name: change.name?.trim() ?? before.name,
            job: change.job?.trim() ?? before.job,
            modelSelection: change.model ?? before.modelSelection,
          };
          if (
            after.name === before.name &&
            after.job === before.job &&
            after.modelSelection === before.modelSelection
          ) {
            return yield* invalid(`The change to ${teammate.name} changes nothing.`);
          }
          items.push({
            id,
            kind: "edit",
            reason,
            person: personOf(teammate),
            seenUpdatedAt: teammate.updatedAt,
            before,
            after,
          });
          break;
        }
        case "remove": {
          const teammate = yield* find(change.teammateId);
          items.push({
            id,
            kind: "remove",
            reason,
            person: personOf(teammate),
            seenUpdatedAt: teammate.updatedAt,
            routines: yield* countRoutines(teammate),
          });
          break;
        }
        case "set_lead": {
          const teammate = yield* find(change.teammateId);
          if (guards(teammate.role)) {
            return yield* invalid("The gatekeeper only delivers: it cannot lead.");
          }
          yield* setLead(personOf(teammate), reason);
          break;
        }
      }
    }
    if (
      items.some(
        (item) =>
          item.kind === "remove" &&
          item.person.teammateId === (newLead as { teammateId: TeammateId } | null)?.teammateId,
      )
    ) {
      return yield* invalid("You cannot remove the teammate you make the lead.");
    }
    if (items.length > TEAM_PROPOSAL_MAX_ITEMS) {
      return yield* invalid(`Propose at most ${TEAM_PROPOSAL_MAX_ITEMS} changes at once.`);
    }
    if (list.length + items.filter(({ kind }) => kind === "create").length > MAX_TEAMMATES) {
      return yield* invalid(`There can be at most ${MAX_TEAMMATES} teammates here.`);
    }
    const at = yield* now;
    const proposal: TeamProposal = {
      id: TeamProposalId.make(yield* uuid),
      threadId: callerThreadId,
      projectId,
      projectTitle: setup.title,
      status: "pending",
      items: items.toSorted((left, right) => ORDER[left.kind] - ORDER[right.kind]),
      createdAt: at,
      updatedAt: at,
    };
    yield* store.modify((data) =>
      Effect.succeed([
        undefined,
        {
          proposals: [
            ...data.proposals.map((other) =>
              other.projectId === projectId && other.status === "pending"
                ? {
                    ...other,
                    status: "stale" as const,
                    staleReason: "A newer proposal took its place.",
                    updatedAt: at,
                  }
                : other,
            ),
            proposal,
          ],
        },
      ] as const),
    );
    return proposal;
  });

  const save = Effect.fnUntraced(function* (
    id: TeamProposalId,
    change: (proposal: TeamProposal) => TeamProposal,
  ) {
    const updatedAt = yield* now;
    return yield* store.modify((data: TeamProposalData) => {
      const current = data.proposals.find((proposal) => proposal.id === id)!;
      const next = { ...change(current), updatedAt };
      return Effect.succeed([next, replaceEntry(data, "proposals", current, next)] as const);
    });
  });

  const tell = (proposal: TeamProposal) =>
    maestroStore
      .modify((data) =>
        Effect.succeed([
          undefined,
          {
            ...data,
            notices: [
              ...data.notices.filter(({ id }) => id !== `proposal:${proposal.id}`),
              { id: `proposal:${proposal.id}`, text: proposalNotice(proposal), fromUser: true },
            ],
          },
        ] as const),
      )
      .pipe(Effect.ignore({ log: true }));

  const applyItem = Effect.fn("TeamProposalService.applyItem")(function* (
    { projectId }: TeamProposal,
    item: TeamProposalItem,
  ) {
    const current = (yield* teammateStore.list).find(
      ({ id }) =>
        id ===
        (item.kind === "create"
          ? item.teammateId
          : item.kind === "set_lead"
            ? item.after.teammateId
            : item.person.teammateId),
    );
    switch (item.kind) {
      case "create":
        // Made before a restart. Saving it again could undo what the person changed since.
        if (current !== undefined) return;
        yield* teammates.save({
          id: item.teammateId,
          ...item.after,
          face: item.face,
          color: item.color,
          hidden: false,
          projectId,
          runtimeMode: item.runtimeMode,
          ...(item.role === null ? {} : { role: item.role as TeammateRole }),
        });
        return;
      case "edit":
        if (current === undefined) {
          return yield* refuse("not-found", "This teammate no longer exists.");
        }
        if (
          current.name === item.after.name &&
          current.job === item.after.job &&
          current.modelSelection.instanceId === item.after.modelSelection.instanceId &&
          current.modelSelection.model === item.after.modelSelection.model
        ) {
          return;
        }
        yield* teammates.save({
          id: current.id,
          expectedUpdatedAt: item.seenUpdatedAt,
          ...item.after,
          face: current.face,
          color: current.color,
          hidden: current.hidden,
          projectId,
          // Ignored for an edit: a permission changes in the conversation, by the person.
          runtimeMode: "approval-required",
        });
        return;
      case "set_lead":
        yield* teammates.setLead({ projectId, teammateId: item.after.teammateId });
        return;
      case "remove":
        if (current === undefined) return;
        yield* teammates.delete({ id: current.id });
    }
  });

  /** Goes on with a proposal saved as `applying`. What was applied already is found, not redone. */
  const apply = Effect.fn("TeamProposalService.apply")(function* (proposal: TeamProposal) {
    for (const item of proposal.items) {
      if (item.outcome !== undefined) continue;
      const error = yield* applyItem(proposal, item).pipe(
        Effect.match({ onSuccess: () => null, onFailure: ({ message }) => message }),
      );
      yield* save(proposal.id, (current) => ({
        ...current,
        items: current.items.map((entry) =>
          entry.id === item.id
            ? error === null
              ? { ...entry, outcome: "applied" as const }
              : { ...entry, outcome: "failed" as const, error: cut(error, 400) }
            : entry,
        ),
      }));
    }
    yield* tell(
      yield* save(proposal.id, (current) => ({
        ...current,
        status: current.items.some(({ outcome }) => outcome === "failed") ? "partial" : "applied",
      })),
    );
  });

  const decide: TeamProposalService["Service"]["decide"] = Effect.fn("TeamProposalService.decide")(
    function* ({ id, action, itemIds, edits, confirmedRemovals }) {
      const proposal = (yield* store.read).proposals.find((candidate) => candidate.id === id);
      if (proposal === undefined) {
        return yield* refuse("not-found", "This proposal is no longer here.");
      }
      if (!isTeamProposalOpen(proposal)) {
        return yield* refuse("stale", "This proposal was already answered.");
      }
      if (proposal.status === "applying") return;
      if (action === "refuse") {
        yield* tell(yield* save(id, (current) => ({ ...current, status: "refused" })));
        return;
      }
      const chosen = new Set(itemIds);
      const items = proposal.items.map((item): TeamProposalItem => {
        if (!chosen.has(item.id)) return { ...item, outcome: "dropped" };
        const edit = edits.find(({ itemId }) => itemId === item.id);
        if (edit === undefined) return item;
        if (item.kind === "create") {
          return {
            ...item,
            after: edit.after,
            runtimeMode: edit.runtimeMode ?? item.runtimeMode,
          };
        }
        return item.kind === "edit" ? { ...item, after: edit.after } : item;
      });
      const kept = items.filter(({ outcome }) => outcome === undefined);
      if (kept.length === 0) {
        return yield* refuse("invalid", "Choose at least one change, or refuse the proposal.");
      }
      const unconfirmed = kept.find(
        (item) => item.kind === "remove" && !confirmedRemovals.includes(item.id),
      );
      if (unconfirmed !== undefined) {
        return yield* refuse("not-allowed", "Confirm each teammate that is removed.");
      }
      for (const item of kept) {
        if (
          item.kind === "set_lead" &&
          items.some(
            (other) =>
              other.kind === "create" &&
              other.teammateId === item.after.teammateId &&
              other.outcome === "dropped",
          )
        ) {
          return yield* refuse("invalid", "The new lead was left out of the team.");
        }
      }
      const reason = staleReason(proposal, kept, yield* teammateStore.list);
      if (reason !== null) {
        yield* tell(
          yield* save(id, (current) => ({ ...current, status: "stale", staleReason: reason })),
        );
        return yield* refuse("stale", `${reason} Nothing was changed.`);
      }
      const setup = yield* setupOf(proposal.projectId);
      for (const item of kept) {
        if (item.kind === "create" || item.kind === "edit") {
          if (item.kind === "edit" && item.after.modelSelection === item.before.modelSelection) {
            continue;
          }
          yield* checkModel(setup, proposal.projectId, item.after.modelSelection);
        }
      }
      yield* apply(yield* save(id, (current) => ({ ...current, status: "applying", items })));
    },
    lock.withPermit,
    Effect.uninterruptible,
  );

  const models: TeamProposalService["Service"]["models"] = (projectId) =>
    Effect.map(setupOf(projectId), (setup) => listModels(setup, projectId));

  yield* forkParked(
    lock
      .withPermit(
        Effect.flatMap(store.read, ({ proposals }) =>
          Effect.forEach(
            proposals.filter(({ status }) => status === "applying"),
            apply,
            { discard: true },
          ),
        ),
      )
      .pipe(Effect.ignoreCause({ log: true })),
  );

  return TeamProposalService.of({ propose, models, decide });
});

export const layer = Layer.effect(TeamProposalService, make);

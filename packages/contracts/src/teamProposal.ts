import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { TeammateId, TeammateSaveInput } from "./teammate.ts";
import { TeammateRequestPerson } from "./teammateRequest.ts";

export const TEAM_PROPOSAL_MAX_ITEMS = 12;
export const TEAM_PROPOSAL_REASON_MAX_CHARS = 400;

export const TeamProposalId = TrimmedNonEmptyString.pipe(Schema.brand("TeamProposalId"));
export type TeamProposalId = typeof TeamProposalId.Type;

/** What an agent may propose about a teammate. A permission is never part of it. */
export const TeamProposalValues = Schema.Struct({
  name: TeammateSaveInput.fields.name,
  job: TeammateSaveInput.fields.job,
  modelSelection: ModelSelection,
});
export type TeamProposalValues = typeof TeamProposalValues.Type;

const itemFields = {
  /** Unique in the proposal. */
  id: TrimmedNonEmptyString,
  reason: Schema.String,
  /** What became of it. Unset while the proposal waits. */
  outcome: Schema.optionalKey(Schema.Literals(["applied", "dropped", "failed"])),
  error: Schema.optionalKey(Schema.String),
};

export const TeamProposalItem = Schema.Union([
  Schema.Struct({
    ...itemFields,
    kind: Schema.Literal("create"),
    /** Chosen when proposed, so applying twice finds the teammate it already made. */
    teammateId: TeammateId,
    role: Schema.NullOr(Schema.String),
    after: TeamProposalValues,
    face: TrimmedNonEmptyString,
    color: TrimmedNonEmptyString,
    /** What "Create team" would give this role. Only the person changes it. */
    runtimeMode: RuntimeMode,
  }),
  Schema.Struct({
    ...itemFields,
    kind: Schema.Literal("edit"),
    person: TeammateRequestPerson,
    /** The version the proposal was made on. */
    seenUpdatedAt: IsoDateTime,
    before: TeamProposalValues,
    after: TeamProposalValues,
  }),
  Schema.Struct({
    ...itemFields,
    kind: Schema.Literal("remove"),
    person: TeammateRequestPerson,
    seenUpdatedAt: IsoDateTime,
    /** Routines that stop with the teammate. */
    routines: Schema.Int,
  }),
  Schema.Struct({
    ...itemFields,
    kind: Schema.Literal("set_lead"),
    before: Schema.NullOr(TeammateRequestPerson),
    after: TeammateRequestPerson,
  }),
]);
export type TeamProposalItem = typeof TeamProposalItem.Type;

export const TeamProposal = Schema.Struct({
  id: TeamProposalId,
  /** The Maestro's conversation. */
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  status: Schema.Literals([
    "pending",
    /** Written before the first change, so a restart goes on where it stopped. */
    "applying",
    "applied",
    /** Some of it could not be applied. Each item says so. */
    "partial",
    "refused",
    /** The team changed after the proposal was made, so nothing of it was applied. */
    "stale",
  ]),
  items: Schema.Array(TeamProposalItem),
  /** Names what changed in the meantime. */
  staleReason: Schema.optionalKey(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TeamProposal = typeof TeamProposal.Type;

export const isTeamProposalOpen = ({ status }: Pick<TeamProposal, "status">): boolean =>
  status === "pending" || status === "applying";

export const TeamProposalDecideInput = Schema.Struct({
  id: TeamProposalId,
  action: Schema.Literals(["apply", "refuse"]),
  /** The items to apply. The others are left out. */
  itemIds: Schema.Array(Schema.String),
  /** The person's own changes to what was proposed. */
  edits: Schema.Array(
    Schema.Struct({
      itemId: Schema.String,
      after: TeamProposalValues,
      /** Only for a new teammate. */
      runtimeMode: Schema.optionalKey(RuntimeMode),
    }),
  ),
  /** Removals the person confirmed one by one. A removal without it is refused. */
  confirmedRemovals: Schema.Array(Schema.String),
});
export type TeamProposalDecideInput = typeof TeamProposalDecideInput.Type;

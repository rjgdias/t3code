import { isTeamProposalOpen, TeamProposal } from "@t3tools/contracts/teamProposal";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import { type FactoryFile, factoryList, makeFactoryFile } from "./factoryFile.ts";

export interface TeamProposalData {
  /** Oldest first. */
  readonly proposals: ReadonlyArray<TeamProposal>;
}

/** Changes to a team that the Maestro proposed, and what became of each. */
export class TeamProposalStore extends Context.Service<
  TeamProposalStore,
  FactoryFile<TeamProposalData>
>()("t3/teammates/TeamProposalStore") {}

export const layer = Layer.effect(
  TeamProposalStore,
  makeFactoryFile("team-proposals", {
    proposals: factoryList(TeamProposal, {
      idOf: ({ id }) => id,
      isOpen: isTeamProposalOpen,
      max: 30,
    }),
  }),
);

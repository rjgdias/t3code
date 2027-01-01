import { isTrialWaiting, trialOfSuggestion } from "@t3tools/client-runtime/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import type { ReactNode } from "react";

import { useFactoryActions, useFactoryState, useTeamQualitySupported } from "../../state/factory";
import { useProjectRules } from "../../state/projectRules";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { Button } from "../ui/button";

/** Opens what the trial of a rule of this project would take. */
export function TryRuleButton(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const isSupported = useTeamQualitySupported(props.environmentId);
  const { canOperate } = useFactoryActions(props.environmentId);
  return !isSupported || !canOperate ? null : (
    <Button
      size="sm"
      variant="outline"
      onClick={() => openTeammateDialog({ kind: "rule-trial", project: props })}
    >
      <T>Try a rule</T>
    </Button>
  );
}

/**
 * What a suggestion for a project's principles offers between its two answers: a trial first, or
 * the way to the one that decides it now. Nothing for other notes, and without a known project.
 */
export function useSuggestionTrial(
  environmentId: EnvironmentId,
  suggestionId: string | null,
  projectId: ProjectId | null,
): { readonly action: ReactNode; readonly held: boolean } | undefined {
  const navigate = useNavigate();
  const isSupported = useTeamQualitySupported(environmentId);
  const factory = useFactoryState(environmentId);
  const { canOperate } = useFactoryActions(environmentId);
  const { rules } = useProjectRules(
    projectId === null || suggestionId === null ? null : environmentId,
    projectId,
  );
  if (!isSupported || suggestionId === null) return undefined;
  const trial = trialOfSuggestion(factory, suggestionId);
  if (trial !== null && trial.status !== "suggested") {
    return {
      held: true,
      action: (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <T>This suggestion is being tried</T>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigate({
                to: "/central",
                search: {
                  environmentId,
                  ...(isTrialWaiting(trial)
                    ? { need: `trial:${trial.id}` }
                    : { panel: "board", step: "improve" }),
                },
              })
            }
          >
            <T context="button, opens what the trial of a rule would take">See the trial</T>
          </Button>
        </div>
      ),
    };
  }
  const isPrinciples = rules?.notes.some(
    (note) => note.kind === "principles" && note.suggestionId === suggestionId,
  );
  if (!canOperate || isPrinciples !== true) return undefined;
  return {
    held: false,
    action: (
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          openTeammateDialog({
            kind: "rule-trial",
            project: { environmentId, projectId: projectId! },
            start: trial === null ? { suggestionId } : { trial },
          })
        }
      >
        <T>Try it first</T>
      </Button>
    ),
  };
}

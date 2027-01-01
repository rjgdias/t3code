import { isTrialWaiting } from "@t3tools/client-runtime/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isRuleTrialOver, type RuleTrial } from "@t3tools/contracts/ruleTrial";
import { T, useGT, useMessages } from "gt-react";
import { UserIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useFactoryActions, useFactoryState } from "../../state/factory";
import { textDirection } from "../../textDirection";
import { RuleTrialCard } from "../factory/RuleTrialCard";
import { TRIAL_STATUSES } from "../factory/ruleTrialText";
import { useUserName } from "../sidebar/sidebarExtras";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import { RowButton } from "./RowButton";

const DECIDED_SHOWN = 3;

/** Whose rule is on trial: the teammate that suggested it, or the user. */
export function TrialFace({
  trial,
  className,
}: {
  readonly trial: RuleTrial;
  readonly className: string;
}) {
  const [name] = useUserName();
  const initial = name?.trim().charAt(0).toUpperCase();
  return trial.proposedBy !== null ? (
    <TeammateFace
      face={trial.proposedBy.face}
      color={trial.proposedBy.color}
      className={className}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background",
        className,
      )}
    >
      {initial ? initial : <UserIcon className="size-3.5" />}
    </span>
  );
}

/** The rules that are on trial and the last that were decided. */
export function ImproveStep(props: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyMap<string, string>;
  readonly chosen: string | null;
  readonly onNeed: (key: string) => void;
  readonly onResults: () => void;
  readonly onLeft: () => void;
}) {
  const { environmentId, projects, chosen } = props;
  const factory = useFactoryState(environmentId);
  const actions = useFactoryActions(environmentId);
  const trials = (factory?.ruleTrials ?? []).filter(
    ({ projectId }) => chosen === null || projectId === chosen,
  );
  const over = trials.filter((trial) => isRuleTrialOver(trial) && trial.tasks.length > 0).reverse();
  const shown = [
    ...trials.filter(isTrialWaiting),
    ...trials.filter((trial) => !isTrialWaiting(trial) && !isRuleTrialOver(trial)),
    ...over.slice(0, DECIDED_SHOWN),
  ];
  const project = chosen ?? [...projects.keys()][0];
  return (
    <div className="space-y-1.5 pt-1.5">
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No rule was tried yet</T>
        </p>
      ) : (
        <ul>
          {shown.map((trial) => (
            <TrialRow
              key={trial.id}
              environmentId={environmentId}
              trial={trial}
              onNeed={props.onNeed}
              onLeft={props.onLeft}
            />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {actions.canOperate && project !== undefined ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              openTeammateDialog({
                kind: "rule-trial",
                project: { environmentId, projectId: project as ProjectId },
              })
            }
          >
            <T>Try a rule</T>
          </Button>
        ) : null}
        {over.length > DECIDED_SHOWN ? (
          <Button size="xs" variant="ghost-muted" onClick={props.onResults}>
            <T>See all in Results</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function TrialRow(props: {
  readonly environmentId: EnvironmentId;
  readonly trial: RuleTrial;
  readonly onNeed: (key: string) => void;
  readonly onLeft: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const panelId = useId();
  const { trial } = props;
  const [open, setOpen] = useState(false);
  const isWaiting = isTrialWaiting(trial);
  const [status, color] = TRIAL_STATUSES[trial.status];
  return (
    <li>
      <RowButton
        hint={`${trial.rule} · ${trial.projectTitle}`}
        expanded={isWaiting ? undefined : open}
        controls={!isWaiting && open ? panelId : undefined}
        onClick={() => (isWaiting ? props.onNeed(`trial:${trial.id}`) : setOpen(!open))}
      >
        <TrialFace trial={trial} className="size-5.5" />
        <span dir={textDirection(trial.rule)} className="min-w-0 flex-1 truncate">
          “{trial.rule}”
        </span>
        <span className={cn("shrink-0 text-xs", color)}>{m(status)}</span>
      </RowButton>
      {open && !isWaiting ? (
        <div id={panelId} role="region" aria-label={gt`Trial of the rule`} className="py-1.5">
          <RuleTrialCard environmentId={props.environmentId} trial={trial} onLeft={props.onLeft} />
        </div>
      ) : null}
    </li>
  );
}

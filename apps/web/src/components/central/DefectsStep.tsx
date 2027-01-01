import {
  type CheckResultAt,
  isPlantedWaiting,
  plantedCount,
  projectChecks,
} from "@t3tools/client-runtime/factory";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { GatekeeperCheck } from "@t3tools/contracts/gatekeeper";
import {
  isPlantedRunOver,
  type PlantedDefect,
  type PlantedRun,
  PlantedRunId,
} from "@t3tools/contracts/plantedDefects";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  MinusIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { cn, randomUUID } from "../../lib/utils";
import { useFactoryActions, useFactoryState } from "../../state/factory";
import { textDirection } from "../../textDirection";
import { CheckOutput } from "../factory/CheckOutput";
import { CHECK_OUTCOMES } from "../factory/factoryText";
import { usePlantedText } from "../factory/plantedText";
import { PlantedRunCard } from "../factory/PlantedRunCard";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { RowButton } from "./RowButton";

/** The checks of a project and whether they notice an error. Several projects get a line each. */
export function DefectsStep(props: {
  readonly environmentId: EnvironmentId;
  /** Those with a team, checks or records, by title. */
  readonly projects: ReadonlyMap<string, string>;
  readonly chosen: string | null;
  readonly onProject: (id: string) => void;
  readonly onNeed: (key: string) => void;
  /** Where the focus goes when its button is gone. */
  readonly onLeft: () => void;
}) {
  const factory = useFactoryState(props.environmentId);
  const { projects, chosen } = props;
  const withChecks = [...projects.keys()].filter((id) =>
    factory?.configs.some((config) => config.projectId === id && config.checks.length > 0),
  );
  const only =
    chosen ??
    (withChecks.length === 1
      ? withChecks[0]!
      : projects.size === 1
        ? [...projects.keys()][0]!
        : null);
  if (factory === null) return null;
  if (only !== null) {
    return (
      <ProjectDefects
        key={only}
        environmentId={props.environmentId}
        projectId={only as ProjectId}
        title={projects.get(only) ?? ""}
        namesProject={chosen === null && projects.size > 1}
        onNeed={props.onNeed}
        onLeft={props.onLeft}
      />
    );
  }
  if (withChecks.length === 0) {
    return (
      <p className="pt-1.5 text-sm text-muted-foreground">
        {projects.size === 0 ? (
          <T context="a step of the work without any job">Nothing now</T>
        ) : (
          <T>No project has checks yet. Choose one above to set them up.</T>
        )}
      </p>
    );
  }
  return (
    <ul className="pt-1.5">
      {withChecks.map((id) => (
        <li key={id}>
          <ProjectLine
            environmentId={props.environmentId}
            projectId={id as ProjectId}
            title={projects.get(id)!}
            onClick={() => props.onProject(id)}
          />
        </li>
      ))}
    </ul>
  );
}

function ProjectLine(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const factory = useFactoryState(props.environmentId)!;
  const results = projectChecks(factory, props.projectId).map(({ result }) => result);
  const failed = results.filter(
    (result) => result?.outcome === "failed" || result?.outcome === "timed-out",
  ).length;
  const passed = results.every((result) => result?.outcome === "passed");
  const [text, color] =
    failed > 0
      ? [gt`${{ count: failed }} failed`, "text-destructive-foreground"]
      : passed
        ? [gt({ context: "the checks of a project" })`all passed`, "text-success-foreground"]
        : [gt({ context: "the checks of a project" })`not checked yet`, "text-muted-foreground"];
  return (
    <RowButton hint={props.title} onClick={props.onClick}>
      <span dir={textDirection(props.title)} className="min-w-0 flex-1 truncate">
        {props.title}
      </span>
      <span className={cn("shrink-0 text-xs", color)}>{text}</span>
    </RowButton>
  );
}

function ProjectDefects(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly namesProject: boolean;
  readonly onNeed: (key: string) => void;
  readonly onLeft: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const outputId = useId();
  const { environmentId, projectId } = props;
  const factory = useFactoryState(environmentId)!;
  const actions = useFactoryActions(environmentId);
  const [opened, setOpened] = useState<string | null>(null);
  const checks = projectChecks(factory, projectId);
  const latest = checks
    .flatMap(({ result }) => (result === null ? [] : [result.at]))
    .toSorted()
    .at(-1);
  const shown = checks.find(({ check }) => check.command === opened)?.result ?? null;
  const setUp = () =>
    openTeammateDialog({ kind: "gatekeeper", project: { environmentId, projectId } });
  const name = props.namesProject ? (
    <>
      <bdi className="font-medium text-foreground">{props.title}</bdi>:{" "}
    </>
  ) : null;
  if (checks.length === 0) {
    return (
      <div className="flex min-h-8 items-center gap-2 pt-1.5 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground wrap-anywhere">
          {name}
          <T>No checks in this project</T>
        </p>
        {actions.canOperate ? (
          <Button size="xs" variant="outline" onClick={setUp}>
            <T context="button, starts the setup of a project's checks">Set up</T>
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="pt-1.5">
      <div className="flex min-h-8 items-center gap-2 text-xs text-muted-foreground">
        <p className="min-w-0 flex-1 wrap-anywhere">
          {name}
          {latest === undefined
            ? gt`Not checked yet. The checks run with the next delivery`
            : gt`Checked ${{ time: formatRelativeTimeLabel(latest, m) }}`}
        </p>
        {actions.canOperate ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Set up the checks of ${{ project: props.title }}`}
            onClick={setUp}
          >
            <SettingsIcon />
          </Button>
        ) : null}
      </div>
      <ul className="grid grid-cols-2 gap-x-3">
        {checks.map(({ check, result }) => (
          <CheckCell
            key={check.command}
            check={check}
            result={result}
            isOld={result !== null && result.at !== latest}
            outputId={outputId}
            isOpen={opened === check.command}
            onToggle={() => setOpened(opened === check.command ? null : check.command)}
          />
        ))}
      </ul>
      {shown === null ? null : (
        <CheckOutput id={outputId} command={shown.command} output={shown.output} />
      )}
      <Planted {...props} branch={branchOf(factory.configs, projectId)} />
    </div>
  );
}

const branchOf = (
  configs: ReadonlyArray<{ readonly projectId: ProjectId; readonly branch: string }>,
  projectId: ProjectId,
) => configs.find((config) => config.projectId === projectId)!.branch;

const CHECK_ICONS = {
  passed: CheckIcon,
  failed: XIcon,
  "timed-out": ClockIcon,
  "not-run": ClockIcon,
} as const;

function CheckCell(props: {
  readonly check: GatekeeperCheck;
  readonly result: CheckResultAt | null;
  /** It ran before the others, so it says when. */
  readonly isOld: boolean;
  readonly outputId: string;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { check, result } = props;
  const outcome = result?.outcome ?? "not-run";
  const Icon = CHECK_ICONS[outcome];
  const { label, look } = CHECK_OUTCOMES[outcome];
  const isNamed = check.name !== undefined;
  const content = (
    <>
      <Icon aria-hidden className={cn("size-3.5 shrink-0", look.color)} />
      <span
        dir={isNamed ? textDirection(check.name!) : "ltr"}
        className={cn(
          "min-w-0 flex-1 truncate text-start",
          isNamed ? "text-sm" : "font-mono text-xs",
        )}
      >
        {check.name ?? check.command}
      </span>
      <span className="sr-only">{result === null ? gt`never ran` : m(label)}</span>
      {props.isOld ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatRelativeTimeLabel(result!.at, m)}
        </span>
      ) : null}
    </>
  );
  const cell = "flex h-8 w-full items-center gap-1.5 pointer-coarse:h-11";
  const hasOutput =
    (outcome === "failed" || outcome === "timed-out") && result!.output.trim() !== "";
  return (
    <li className={cn("min-w-0", !isNamed && "col-span-2")}>
      <Tooltip>
        {hasOutput ? (
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-expanded={props.isOpen}
                aria-controls={props.isOpen ? props.outputId : undefined}
                onClick={props.onToggle}
                className={cn(
                  cell,
                  "cursor-pointer rounded-md outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                )}
              />
            }
          >
            {content}
          </TooltipTrigger>
        ) : (
          <TooltipTrigger render={<span className={cell} />}>{content}</TooltipTrigger>
        )}
        <TooltipPopup>
          <span dir="ltr" className="font-mono wrap-anywhere">
            {check.command}
          </span>
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

/** The defects of a run, one square each. */
export function PlantedMarks({ defects }: { readonly defects: ReadonlyArray<PlantedDefect> }) {
  const gt = useGT();
  const looks = {
    waiting: [gt`waits`, "text-muted-foreground", null],
    running: [gt`being checked`, "text-info-foreground", null],
    caught: [gt`caught`, "text-success-foreground", CheckIcon],
    missed: [gt`not caught`, "text-warning-foreground", CircleAlertIcon],
    inconclusive: [gt`could not be told`, "text-muted-foreground", MinusIcon],
  } as const;
  if (defects.length === 0) return null;
  return (
    <ul className="flex gap-1.5" aria-label={gt`Planted defects`}>
      {defects.map(({ id, outcome }, index) => {
        const [text, color, Icon] = looks[outcome];
        return (
          <li
            key={id}
            className={cn(
              "flex size-5.5 items-center justify-center rounded-md border border-current text-xs font-semibold tabular-nums",
              color,
            )}
          >
            {Icon === null ? (
              <span aria-hidden>{index + 1}</span>
            ) : (
              <Icon aria-hidden className="size-3.5" />
            )}
            <span className="sr-only">{gt`Defect ${{ number: index + 1 }}: ${{ result: text }}`}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Planted(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly branch: string;
  readonly onNeed: (key: string) => void;
  readonly onLeft: () => void;
}) {
  const gt = useGT();
  const detailId = useId();
  const textOf = usePlantedText();
  const { environmentId, projectId } = props;
  const factory = useFactoryState(environmentId)!;
  const actions = useFactoryActions(environmentId);
  const [asks, setAsks] = useState(false);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const run: PlantedRun | null =
    factory.plantedRuns.findLast((one) => one.projectId === projectId) ?? null;
  const isOver = run === null || isPlantedRunOver(run);
  const isOtherRunning = factory.plantedRuns.some(
    (one) => one.projectId !== projectId && !isPlantedRunOver(one),
  );
  const isOpened = run !== null && openedId === run.id;
  const missed = run === null ? 0 : plantedCount(run).missed;
  const text =
    run === null ? gt`See whether the checks catch an error put in on purpose` : textOf(run);
  const hasDetail = isOver && run !== null && (missed > 0 || run.problem !== null);
  return (
    <div className="mt-1.5 space-y-1.5 border-t pt-2.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h4 className="text-sm font-medium">
            <T>Planted defect</T>
          </h4>
          <p className="text-xs text-muted-foreground wrap-anywhere">{text}</p>
          {isOver && isOtherRunning ? (
            <p className="text-xs text-muted-foreground">
              <T>Another project is being tried now</T>
            </p>
          ) : null}
        </div>
        {!actions.canOperate ? null : isOver ? (
          <Button
            size="xs"
            variant="outline"
            disabled={actions.disabled || isOtherRunning}
            onClick={() => setAsks(true)}
          >
            {run === null ? (
              <T context="button, tries whether the checks catch an error">Try it</T>
            ) : (
              <T context="button, tries whether the checks catch an error">Try again</T>
            )}
          </Button>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={actions.disabled}
            onClick={async () => {
              if (await actions.actOnPlanted({ action: "stop", id: run.id })) props.onLeft();
            }}
          >
            <T context="button, ends what is running">Stop</T>
          </Button>
        )}
      </div>
      {/* Only the start and the end are said aloud, not each defect. */}
      <p role="status" className="sr-only">
        {run === null ? null : isOver ? text : gt`Trying the checks`}
      </p>
      {run === null ? null : <PlantedMarks defects={run.defects} />}
      {hasDetail ? (
        <>
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={isPlantedWaiting(run) ? undefined : isOpened}
            aria-controls={isOpened ? detailId : undefined}
            onClick={() =>
              isPlantedWaiting(run)
                ? props.onNeed(`planted:${run.id}`)
                : setOpenedId(isOpened ? null : run.id)
            }
          >
            {missed > 0 ? (
              <T>See what passed</T>
            ) : run.status === "base-fails" ? (
              <T>See the output</T>
            ) : (
              <T>See why</T>
            )}
          </Button>
          {!isOpened ? null : missed > 0 ? (
            <div id={detailId}>
              <PlantedRunCard environmentId={environmentId} run={run} />
            </div>
          ) : (
            <CheckOutput id={detailId} command={gt`the checks`} output={run.problem!} />
          )}
        </>
      ) : null}
      {asks ? (
        <AlertDialog open onOpenChange={(open) => !open && setAsks(false)}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                <T>Prove that the checks catch an error?</T>
              </AlertDialogTitle>
              <AlertDialogDescription>
                {gt`Up to 5 small errors go, one at a time, into a separate copy of ${{ branch: props.branch }}, and the checks run on each. Your code and your branches stay as they are, and the copy is deleted at the end.`}{" "}
                <T>
                  The checks run for real, so a database or service they use is touched too. It can
                  take a while.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" size="sm" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                size="sm"
                disabled={actions.disabled}
                onClick={async () => {
                  setAsks(false);
                  await actions.actOnPlanted({
                    action: "start",
                    id: PlantedRunId.make(randomUUID()),
                    projectId,
                  });
                  props.onLeft();
                }}
              >
                <T context="button, tries whether the checks catch an error">Try it</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </div>
  );
}

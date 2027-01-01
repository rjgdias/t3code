import { centralTeamMap } from "@t3tools/client-runtime/central";
import { type FactoryState, isBatchWaiting, pairWorkOf } from "@t3tools/client-runtime/factory";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { CanvasTeammateCard, TeammateCanvas } from "@t3tools/client-runtime/teammate-canvas";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, FolderIcon, UserIcon } from "lucide-react";
import { useId, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useProjectQueues } from "../../state/factory";
import { useTeammate } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { CanvasStateRow } from "../teammates/canvas/CanvasCard";
import { ALL_PROJECTS } from "../teammates/canvas/canvasMemory";
import { LINE_LOOKS } from "../teammates/canvas/canvasText";
import { TeammateCrown } from "../teammates/TeammateCrown";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { TeammateFace } from "../teammates/TeammateFace";
import { useTeammateActions } from "../teammates/useTeammateActions";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

function Teammate(props: {
  readonly card: CanvasTeammateCard;
  /** Null for the Maestro, whose crown says what it is. */
  readonly project: string | null;
  /** Writes a lead's project next to it, where no title does. */
  readonly namesProject?: boolean;
  readonly className: string;
  /** Said in place of its state. */
  readonly note?: { readonly text: string; readonly color: string } | undefined;
  readonly onOpen?: (() => void) | undefined;
  readonly isCompact?: boolean;
}) {
  const gt = useGT();
  const { card, project, note } = props;
  const entry = useTeammate(card.entryKey);
  const { openTeammate } = useTeammateActions();
  if (entry === null) return null;
  const { crown } = card;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={props.onOpen ?? (() => void openTeammate(entry))}
            className={cn(
              "flex cursor-pointer items-center gap-1.75 text-start text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              props.className,
            )}
          />
        }
      >
        <TeammateFace
          face={card.face}
          color={card.color}
          className={cn("rounded-lg", props.isCompact ? "size-7" : "size-8.5")}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              dir="auto"
              className={cn(
                "truncate leading-4.5 font-semibold",
                props.isCompact ? "text-xs" : "text-sm",
              )}
            >
              {card.name}
            </span>
            <TeammateCrown entry={entry} className="size-3.5" />
            {project !== null && crown === null ? (
              <span className="sr-only">{gt`Teammate of ${{ project }}`}</span>
            ) : null}
            {project !== null && crown === "lead" && props.namesProject === true ? (
              // The crown says the same to a screen reader.
              <span
                aria-hidden
                dir={textDirection(project)}
                className="min-w-0 flex-1 basis-0 truncate text-end text-xs text-muted-foreground"
              >
                {project}
              </span>
            ) : null}
          </span>
          {note === undefined ? (
            <CanvasStateRow state={card.state} className="gap-1" />
          ) : (
            <span className={cn("block truncate text-xs", note.color)}>{note.text}</span>
          )}
        </span>
      </TooltipTrigger>
      {project === null ? null : <TooltipPopup>{project}</TooltipPopup>}
    </Tooltip>
  );
}

const LIST_ROW = "min-h-13 w-full rounded-lg px-2 hover:bg-accent/60";
/** Where the full columns of a team with a pair or a gatekeeper fit, and where the narrow ones do. */
const WIDE = 920;
const NARROWEST = 790;
const MAX_DOTS = 4;

function MapTeammate(props: {
  readonly card: CanvasTeammateCard;
  readonly project: string | null;
  readonly isCompact: boolean;
  readonly guard: {
    readonly isOff: boolean;
    readonly note: { readonly text: string; readonly color: string };
    readonly onOpen: () => void;
  } | null;
  readonly note: { readonly text: string; readonly color: string } | undefined;
}) {
  const { card, guard } = props;
  return (
    <Teammate
      card={card}
      project={props.project}
      namesProject
      isCompact={props.isCompact}
      note={guard?.note ?? props.note}
      onOpen={guard?.onOpen}
      className={cn(
        "w-full rounded-lg border bg-card px-1.5 hover:border-muted-foreground",
        props.isCompact ? "py-1.5" : "py-2",
        card.state === "working" && "border-muted-foreground",
        guard?.isOff && "border-dashed",
      )}
    />
  );
}

/** Who answers to whom, and who asked whom for something now. The whole canvas has the rest. */
export function CentralTeamMap(props: {
  readonly environmentId: EnvironmentId;
  readonly canvas: TeammateCanvas;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly factory: FactoryState | null;
  readonly onNeed: (key: string) => void;
}) {
  const gt = useGT();
  const markerId = useId();
  const { environmentId, factory } = props;
  const [width, setWidth] = useState(0);
  const queues = useProjectQueues(environmentId);
  const { openConversation } = useTeammateActions();
  const isCompact = width < WIDE;
  const map = centralTeamMap(
    props.canvas,
    new Map(
      factory === null
        ? []
        : props.entries.flatMap(({ key, teammate }) =>
            teammate.role === undefined ? [] : [[key, teammate.role]],
          ),
    ),
    isCompact,
  );
  // Without the wider columns, the width at which it shows is in its classes alone.
  const isDrawn = map.hasFactory ? width >= NARROWEST : null;
  const queueOf = (projectId: string | null) => queues.find((one) => one.projectId === projectId);
  const guardOf = (card: CanvasTeammateCard) => {
    const queue = queueOf(card.group);
    const batch = queue?.batch ?? null;
    const isOff = queue?.config?.enabled !== true;
    const projectId = card.group;
    const entry = props.entries.find(({ key }) => key === card.entryKey);
    return {
      isOff,
      note: isOff
        ? { text: gt({ context: "state of the Gatekeeper" })`off`, color: "text-muted-foreground" }
        : batch === null
          ? {
              text: gt({
                context: "state of the Gatekeeper, on a small card",
              })`only it delivers`,
              color: "text-muted-foreground",
            }
          : isBatchWaiting(batch)
            ? {
                text:
                  batch.status === "awaiting-yes"
                    ? gt({
                        context: "state of the Gatekeeper, on a small card",
                      })`waits for your yes`
                    : gt({ context: "state of the Gatekeeper, on a small card" })`waits for you`,
                color: "text-warning-foreground",
              }
            : {
                text: gt({
                  context: "state of the Gatekeeper, on a small card",
                })`checking ${{ count: batch.changeIds.length }}`,
                color: "text-info-foreground",
              },
      onOpen: () => {
        if (isOff && projectId !== null) {
          openTeammateDialog({ kind: "gatekeeper", project: { environmentId, projectId } });
        } else if (batch !== null && isBatchWaiting(batch)) props.onNeed(`delivery:${batch.id}`);
        else if (entry !== undefined) void openConversation(entry);
      },
    };
  };
  const pairNoteOf = (card: CanvasTeammateCard) => {
    const entry = props.entries.find(({ key }) => key === card.entryKey);
    const work = card.state !== "idle" ? null : pairWorkOf(factory, entry?.teammate.id ?? null);
    if (work === null) return undefined;
    return {
      text:
        work === "writing"
          ? gt({ context: "someone in a job for two, on the board" })`doing it`
          : gt({ context: "someone in a job for two, on the board" })`reviewing`,
      color: "text-info-foreground",
    };
  };
  const isReviewing = (projectId: string) =>
    factory?.pairs.some(
      (pair) => pair.kind === "pair" && pair.projectId === projectId && pair.phase === "reviewing",
    ) === true;
  const deliveredIn = (projectId: string) => queueOf(projectId)?.delivered.length ?? 0;
  const branchOf = (projectId: string) =>
    queueOf(projectId)?.config?.branch ??
    gt({ context: "the main branch of a project" })`main branch`;
  const sentences = [
    ...map.crossings.map(({ projectId }) =>
      isReviewing(projectId)
        ? gt`Teammates are reviewing work without knowing who did it.`
        : gt`In work for two, the reviewers do not know who did it.`,
    ),
    ...map.rails.map(({ projectId }) => {
      const count = deliveredIn(projectId);
      const branch = branchOf(projectId);
      return gt`${plural({ count }, { one: part`The Gatekeeper delivers to ${{ branch }}. ${{ count }} delivery in the last 24 hours.`, other: part`The Gatekeeper delivers to ${{ branch }}. ${{ count }} deliveries in the last 24 hours.` })}`;
    }),
  ];
  const { hidden } = map;
  const wholeCanvas = (
    <Link
      to="/canvas"
      search={{ env: props.environmentId, project: ALL_PROJECTS }}
      className="inline-flex min-h-6 items-center gap-1 rounded-md bg-background px-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
    >
      {hidden > 0
        ? gt`${plural({ count: hidden }, { one: part`${{ count: hidden }} more on the canvas`, other: part`${{ count: hidden }} more on the canvas` })}`
        : gt`Open the canvas`}
      <ChevronRightIcon aria-hidden className="size-3.5 rtl:-scale-x-100" />
    </Link>
  );
  const { node: nodeSize, you: youSize } = map.sizes;
  return (
    <div
      className="shrink-0"
      ref={(element) =>
        element === null
          ? undefined
          : observeResize(element, ([entry]) => setWidth(entry?.contentRect.width ?? 0))
      }
    >
      <div
        className={cn(
          "relative border-y",
          isDrawn === null ? "hidden @min-[47.5rem]/central:block" : isDrawn ? undefined : "hidden",
        )}
      >
        <div
          dir="ltr"
          className="overflow-x-auto px-7.5 pb-6"
          style={{
            backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
            backgroundSize: "22px 22px",
          }}
        >
          <div className="relative" style={{ width: map.width, height: map.height }}>
            <svg aria-hidden className="absolute inset-0 size-full" fill="none">
              <g className="text-muted-foreground/60" stroke="currentColor" strokeWidth={1.5}>
                {map.teamPaths.map((path, index) => (
                  // Several teammates can share one line, and its place is all it has.
                  // oxlint-disable-next-line react/no-array-index-key
                  <path key={index} d={path} />
                ))}
              </g>
              {map.crossings.map(({ projectId, paths }) => {
                const isActive = isReviewing(projectId);
                return (
                  <g
                    key={projectId}
                    className={isActive ? "text-info-foreground" : "text-muted-foreground/60"}
                    stroke="currentColor"
                    strokeWidth={isActive ? 2.5 : 1.5}
                  >
                    {paths.map((path) => (
                      <path key={path} d={path} />
                    ))}
                  </g>
                );
              })}
              {map.rails.map(({ projectId, x, y, path }) => (
                <g key={projectId} className="text-muted-foreground" stroke="currentColor">
                  <path d={path} strokeWidth={1.5} strokeDasharray="4 4" />
                  <path d={`M ${x} ${y} H ${x + nodeSize.width}`} strokeWidth={1.5} />
                  {Array.from({ length: Math.min(MAX_DOTS, deliveredIn(projectId)) }, (_, dot) => (
                    <circle
                      key={dot}
                      className="text-success-foreground"
                      cx={x + nodeSize.width - 8 - dot * 14}
                      cy={y}
                      r={4}
                      fill="currentColor"
                      stroke="none"
                    />
                  ))}
                </g>
              ))}
              {map.requests.map(({ line, path }) => {
                const look = LINE_LOOKS[line.state];
                const id = `${markerId}:${line.id}`;
                return (
                  <g key={line.id} className={look.color}>
                    <marker
                      id={id}
                      viewBox="0 0 8 8"
                      refX={7}
                      refY={4}
                      markerWidth={8}
                      markerHeight={8}
                      markerUnits="userSpaceOnUse"
                      orient="auto"
                    >
                      <path d="M 0 0 L 8 4 L 0 8 z" fill="currentColor" />
                    </marker>
                    <path d={path} stroke="currentColor" {...look.line} markerEnd={`url(#${id})`} />
                  </g>
                );
              })}
            </svg>
            {map.crossings.map(({ projectId, label }) => (
              <Tooltip key={projectId}>
                <TooltipTrigger
                  render={
                    <span
                      aria-hidden
                      className="absolute -translate-x-1/2 -translate-y-1/2 rounded-sm bg-background px-1 text-xs whitespace-nowrap text-muted-foreground"
                      style={{ left: label.x, top: label.y }}
                    />
                  }
                >
                  <T context="about two reviewers, under the drawing">do not know who did it</T>
                </TooltipTrigger>
                <TooltipPopup>
                  <T>In work for two, the reviewers are not told the name of who did it</T>
                </TooltipPopup>
              </Tooltip>
            ))}
            {map.rails.map(({ projectId, x, y }) => (
              <span
                key={projectId}
                aria-hidden
                dir="ltr"
                className="absolute -translate-y-full truncate font-mono text-xs text-muted-foreground"
                style={{ left: x, top: y - 2, maxWidth: nodeSize.width }}
              >
                {branchOf(projectId)}
              </span>
            ))}
            {sentences.length === 0 ? null : (
              <ul className="sr-only">
                {[...new Set(sentences)].map((sentence) => (
                  <li key={sentence}>{sentence}</li>
                ))}
              </ul>
            )}
            <ul className="m-0 p-0">
              <li
                className="absolute flex -translate-y-1/2 flex-col items-center justify-center rounded-full bg-foreground text-background"
                style={{ top: map.you.y, width: youSize, height: youSize }}
              >
                <UserIcon aria-hidden className="size-5" />
                <span className="text-xs font-semibold">
                  <T context="the user, in the drawing of the team">You</T>
                </span>
              </li>
              {map.nodes.map((node) => (
                <li
                  key={node.kind === "project" ? node.project.id : node.card.id}
                  className="absolute flex"
                  style={{ left: node.x, top: node.y, ...nodeSize }}
                >
                  {node.kind === "project" ? (
                    <span className="flex w-full items-center gap-2 rounded-lg border border-dashed bg-background px-3 text-sm font-semibold text-muted-foreground">
                      <FolderIcon aria-hidden className="size-4 shrink-0" />
                      <span dir={textDirection(node.project.title)} className="truncate">
                        {node.project.title}
                      </span>
                    </span>
                  ) : (
                    <MapTeammate
                      card={node.card}
                      project={node.project}
                      isCompact={map.hasFactory && isCompact}
                      guard={node.isGatekeeper ? guardOf(node.card) : null}
                      note={pairNoteOf(node.card)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="absolute end-3 bottom-2">{wholeCanvas}</div>
      </div>
      <div
        className={cn(
          "border-y px-4 py-2",
          isDrawn === null ? "@min-[47.5rem]/central:hidden" : isDrawn ? "hidden" : undefined,
        )}
      >
        {map.projects.map(({ project, cards, blind, gatekeeper }) => (
          <div key={project?.id ?? "maestro"}>
            {project === null ? null : (
              <h3
                dir={textDirection(project.title)}
                className="truncate px-2 pt-2 text-xs font-medium text-muted-foreground"
              >
                {project.title}
              </h3>
            )}
            <ul>
              {cards.map((card) => (
                <li key={card.id}>
                  <Teammate
                    card={card}
                    project={project?.title ?? null}
                    className={LIST_ROW}
                    note={pairNoteOf(card)}
                  />
                </li>
              ))}
            </ul>
            {blind.length === 0 ? null : (
              <>
                <h4 className="px-2 pt-2 text-xs text-muted-foreground">
                  <T context="group of two reviewers">Do not know who did it</T>
                </h4>
                <ul>
                  {blind.map((card) => (
                    <li key={card.id}>
                      <Teammate
                        card={card}
                        project={project?.title ?? null}
                        className={LIST_ROW}
                        note={pairNoteOf(card)}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {gatekeeper === null ? null : (
              <Teammate
                card={gatekeeper}
                project={project?.title ?? null}
                className={LIST_ROW}
                note={guardOf(gatekeeper).note}
                onOpen={guardOf(gatekeeper).onOpen}
              />
            )}
          </div>
        ))}
        {wholeCanvas}
      </div>
    </div>
  );
}

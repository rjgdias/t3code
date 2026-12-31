import { CENTRAL_NODE, CENTRAL_YOU_SIZE, centralTeamMap } from "@t3tools/client-runtime/central";
import type { CanvasTeammateCard, TeammateCanvas } from "@t3tools/client-runtime/teammate-canvas";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, FolderIcon, UserIcon } from "lucide-react";
import { useId } from "react";

import { cn } from "../../lib/utils";
import { useTeammate } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { CanvasStateRow } from "../teammates/canvas/CanvasCard";
import { ALL_PROJECTS } from "../teammates/canvas/canvasMemory";
import { LINE_LOOKS } from "../teammates/canvas/canvasText";
import { TeammateCrown } from "../teammates/TeammateCrown";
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
}) {
  const gt = useGT();
  const { card, project } = props;
  const entry = useTeammate(card.entryKey);
  const { openConversation } = useTeammateActions();
  if (entry === null) return null;
  const { crown } = card;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={() => void openConversation(entry)}
            className={cn(
              "flex cursor-pointer items-center gap-1.75 text-start text-card-foreground outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              props.className,
            )}
          />
        }
      >
        <TeammateFace face={card.face} color={card.color} className="size-8.5 rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span dir="auto" className="truncate text-sm leading-4.5 font-semibold">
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
          <CanvasStateRow state={card.state} className="gap-1" />
        </span>
      </TooltipTrigger>
      {project === null ? null : <TooltipPopup>{project}</TooltipPopup>}
    </Tooltip>
  );
}

/** Who answers to whom, and who asked whom for something now. The whole canvas has the rest. */
export function CentralTeamMap(props: {
  readonly environmentId: EnvironmentId;
  readonly canvas: TeammateCanvas;
}) {
  const gt = useGT();
  const markerId = useId();
  const map = centralTeamMap(props.canvas);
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
  return (
    <>
      <div className="relative hidden shrink-0 border-y @min-[47.5rem]/central:block">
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
            <ul className="m-0 p-0">
              <li
                className="absolute flex -translate-y-1/2 flex-col items-center justify-center rounded-full bg-foreground text-background"
                style={{ top: map.you.y, width: CENTRAL_YOU_SIZE, height: CENTRAL_YOU_SIZE }}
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
                  style={{ left: node.x, top: node.y, ...CENTRAL_NODE }}
                >
                  {node.kind === "project" ? (
                    <span className="flex w-full items-center gap-2 rounded-lg border border-dashed bg-background px-3 text-sm font-semibold text-muted-foreground">
                      <FolderIcon aria-hidden className="size-4 shrink-0" />
                      <span dir={textDirection(node.project.title)} className="truncate">
                        {node.project.title}
                      </span>
                    </span>
                  ) : (
                    <Teammate
                      card={node.card}
                      project={node.project}
                      namesProject
                      className={cn(
                        "w-full rounded-lg border bg-card px-1.5 py-2 hover:border-muted-foreground",
                        node.card.state === "working" && "border-muted-foreground",
                      )}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="absolute end-3 bottom-2">{wholeCanvas}</div>
      </div>
      <div className="shrink-0 border-y px-4 py-2 @min-[47.5rem]/central:hidden">
        {map.projects.map(({ project, cards }) => (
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
                    className="min-h-13 w-full rounded-lg px-2 hover:bg-accent/60"
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
        {wholeCanvas}
      </div>
    </>
  );
}

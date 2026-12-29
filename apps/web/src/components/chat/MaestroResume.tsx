import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  maestroJobState,
  type MaestroOpenJob,
  maestroOf,
  type MaestroWaitingItem,
} from "@t3tools/client-runtime/maestro";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MaestroPlan } from "@t3tools/contracts/maestro";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { NetworkIcon, XIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { useMaestroSummary } from "../../state/maestro";
import { useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ALL_PROJECTS } from "../teammates/canvas/canvasMemory";
import { MAESTRO_JOB_LOOKS } from "../teammates/maestroText";
import { TeammateCrown } from "../teammates/TeammateCrown";
import { TeammateFace } from "../teammates/TeammateFace";
import { useModelText } from "../teammates/useModelText";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { MaestroAskCard } from "./MaestroAskCard";
import { MaestroPlanCard } from "./MaestroPlanCard";
import { followAnswer, useMaestroActions } from "./useMaestroActions";

/** Where the work stopped, on top of the Maestro's conversation. Nothing in any other. */
export function MaestroResume(props: {
  readonly thread: ScopedThreadRef | null;
  readonly onRevisePlan: (plan: MaestroPlan) => void;
}) {
  const entries = useTeammates();
  const { thread } = props;
  const entry = thread === null ? null : maestroOf(entries, thread.environmentId);
  return entry === null || entry.teammate.mainThreadId !== thread?.threadId ? null : (
    <ResumeStrip entry={entry} onRevisePlan={props.onRevisePlan} />
  );
}

function ResumeStrip({
  entry,
  onRevisePlan,
}: {
  readonly entry: TeammateEntry;
  readonly onRevisePlan: (plan: MaestroPlan) => void;
}) {
  const gt = useGT();
  const { environmentId, teammate } = entry;
  const summary = useMaestroSummary(environmentId);
  const model = useModelText(entry);
  const active = summary?.active.length ?? 0;
  const waiting = summary?.waiting.length ?? 0;
  const saved = summary?.decisions.length ?? 0;
  const [first] = summary?.waiting ?? [];
  return (
    <section
      aria-label={gt`Where it stopped`}
      className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b bg-background px-3 py-1.5 text-xs"
    >
      <TeammateFace face={teammate.face} color={teammate.color} className="size-5" />
      <TeammateCrown entry={entry} className="me-1" />
      <h2 className="me-1 font-semibold">
        <T>Where it stopped</T>
      </h2>
      {summary === null ? (
        <span role="status" className="text-muted-foreground">
          <T>Loading…</T>
        </span>
      ) : (
        <>
          <Indicator
            title={gt`In progress`}
            empty={gt`Nothing in progress`}
            color={active > 0 ? "text-info-foreground" : "text-muted-foreground"}
            label={
              active === 0
                ? gt`Nothing in progress`
                : gt`${plural({ count: active }, { one: part`${{ count: active }} in progress`, other: part`${{ count: active }} in progress` })}`
            }
            count={active}
          >
            {() => (
              <ul className="m-0 divide-y p-0">
                {summary.active.map((one) => (
                  <JobLine
                    key={`${one.plan.id}:${one.job.id}`}
                    environmentId={environmentId}
                    {...one}
                  />
                ))}
              </ul>
            )}
          </Indicator>
          <Indicator
            title={gt`Waiting for you`}
            empty={gt`Nothing waiting for you`}
            color={waiting > 0 ? "text-warning-foreground" : "text-muted-foreground"}
            label={
              waiting === 0
                ? gt`Nothing waiting for you`
                : waiting === 1 && first?.kind === "plan"
                  ? gt`1 plan waiting for you`
                  : gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} waiting for you`, other: part`${{ count: waiting }} waiting for you` })}`
            }
            count={waiting}
          >
            {(close) => (
              <div className="space-y-3">
                {summary.waiting.map((item) => (
                  <WaitingItem
                    key={waitingKey(item)}
                    environmentId={environmentId}
                    item={item}
                    onRevise={(plan) => {
                      close();
                      onRevisePlan(plan);
                    }}
                  />
                ))}
              </div>
            )}
          </Indicator>
          <Indicator
            title={gt`Saved decisions`}
            empty={gt`No saved decisions`}
            color="text-muted-foreground"
            label={
              saved === 0
                ? gt`No saved decisions`
                : gt`${plural({ count: saved }, { one: part`${{ count: saved }} saved decision`, other: part`${{ count: saved }} saved decisions` })}`
            }
            count={saved}
          >
            {() => <Decisions entry={entry} />}
          </Indicator>
        </>
      )}
      <span className="ms-auto flex min-w-0 items-center gap-2">
        <span className="hidden truncate text-muted-foreground md:inline">{model}</span>
        <Button
          size="xs"
          variant="outline"
          render={<Link to="/canvas" search={{ env: environmentId, project: ALL_PROJECTS }} />}
        >
          <NetworkIcon />
          <T>See on the canvas</T>
        </Button>
      </span>
    </section>
  );
}

function Indicator(props: {
  readonly title: string;
  readonly label: string;
  readonly empty: string;
  readonly color: string;
  readonly count: number;
  readonly children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
        <span aria-live="polite" className={props.color}>
          {props.label}
        </span>
      </PopoverTrigger>
      {/* On the popup, not on its first button: a second Enter must not approve anything. */}
      <PopoverPopup ref={popupRef} initialFocus={popupRef} align="start" width="lg">
        <div className="space-y-3">
          <PopoverTitle>{props.title}</PopoverTitle>
          {props.count === 0 ? (
            <p className="text-muted-foreground text-sm">{props.empty}</p>
          ) : (
            props.children(() => setOpen(false))
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

const waitingKey = (item: MaestroWaitingItem) =>
  item.kind === "plan"
    ? item.plan.id
    : item.kind === "ask"
      ? item.ask.id
      : `${item.plan.id}:${item.job.id}`;

function WaitingItem(props: {
  readonly environmentId: EnvironmentId;
  readonly item: MaestroWaitingItem;
  readonly onRevise: (plan: MaestroPlan) => void;
}) {
  const { environmentId, item } = props;
  return item.kind === "plan" ? (
    <MaestroPlanCard environmentId={environmentId} plan={item.plan} onRevise={props.onRevise} />
  ) : item.kind === "ask" ? (
    <MaestroAskCard environmentId={environmentId} ask={item.ask} threadId={null} />
  ) : (
    <ul className="m-0 p-0">
      <JobLine environmentId={environmentId} plan={item.plan} job={item.job} needsYou />
    </ul>
  );
}

function JobLine({
  environmentId,
  plan,
  job,
  needsYou = false,
}: MaestroOpenJob & { readonly environmentId: EnvironmentId; readonly needsYou?: boolean }) {
  const m = useMessages();
  const look = MAESTRO_JOB_LOOKS[needsYou ? "needs-you" : maestroJobState(plan, job)];
  return (
    <li className="flex list-none items-center gap-2.5 py-2 text-sm">
      <TeammateFace face={job.person.face} color={job.person.color} className="size-5.5" />
      <div className="min-w-0 flex-1">
        <p dir={textDirection(job.title)} className="font-medium wrap-anywhere">
          {job.title}
        </p>
        <p className="text-muted-foreground text-xs">
          {`${job.projectTitle} · ${job.person.name}`}
        </p>
        <p className={cn("flex items-center gap-1.5 text-xs", look.color)}>
          <look.icon aria-hidden className="size-3.5 shrink-0" />
          {m(look.label)}
        </p>
      </div>
      {job.threadId === null ? null : (
        <Button
          size="xs"
          variant="outline"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(scopeThreadRef(environmentId, job.threadId))}
            />
          }
        >
          <T>Open conversation</T>
        </Button>
      )}
    </li>
  );
}

function Decisions({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const summary = useMaestroSummary(entry.environmentId);
  const actions = useMaestroActions(entry.environmentId);
  return (
    <ul className="m-0 divide-y p-0">
      {(summary?.decisions ?? []).map(({ id, text }) => (
        <li key={id} className="flex list-none items-start gap-2 py-1.5 text-sm">
          <span dir={textDirection(text)} className="min-w-0 flex-1 wrap-anywhere">
            {text}
          </span>
          {actions.canOperate ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={actions.disabled}
              aria-label={gt`Delete the decision: ${{ text }}`}
              onClick={(event) =>
                void followAnswer(event.currentTarget, actions.deleteDecision(id))
              }
            >
              <XIcon />
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

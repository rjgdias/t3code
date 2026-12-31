import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MaestroAsk } from "@t3tools/contracts/maestro";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { useId } from "react";

import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { MAESTRO_ALLOW_LABELS } from "../teammates/maestroText";
import { NotConnected } from "../teammates/NotConnected";
import { Button } from "../ui/button";
import { followAnswer, useMaestroActions } from "./useMaestroActions";

/** One action that waits for the user's yes. */
export function MaestroAskCard(props: {
  readonly environmentId: EnvironmentId;
  readonly ask: MaestroAsk;
  /** The conversation the card is in. The one who asks needs no link to itself. */
  readonly threadId: ThreadId | null;
  /** Inside a row that already says what it is. */
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const { environmentId, ask } = props;
  const actions = useMaestroActions(environmentId);
  const { name } = ask.person;
  const isOpen = ask.status === "open";
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "overflow-hidden bg-card text-card-foreground",
        props.embedded ? "rounded-b-xl" : "rounded-xl border",
        isOpen && !props.embedded ? "border-warning-foreground" : "border-border",
      )}
    >
      <h3
        id={titleId}
        className={cn(
          "flex items-center gap-2 px-3.5 py-2.5 font-semibold text-sm",
          props.embedded && "sr-only",
          isOpen ? "text-warning-foreground" : "text-muted-foreground",
        )}
      >
        <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <T>I need your yes</T>
      </h3>
      <div className={cn("space-y-0.5 px-3.5 py-2.5", !props.embedded && "border-t")}>
        <p dir={textDirection(ask.description)} className="font-semibold text-sm wrap-anywhere">
          {ask.description}
        </p>
        <p className="text-muted-foreground text-xs wrap-anywhere">
          {ask.projectTitle === null
            ? gt`Asked by ${{ name }}.`
            : gt`Asked by ${{ name }}, in ${{ project: ask.projectTitle }}.`}
          {ask.listed ? (
            <>
              {" "}
              <T>It is on your list of what always needs a yes.</T>
            </>
          ) : null}
        </p>
      </div>
      <div
        data-result
        tabIndex={-1}
        aria-live="polite"
        className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {ask.status === "allowed" ? (
          <span className="text-success-foreground">
            <T>Allowed by you.</T>
          </span>
        ) : ask.status === "refused" ? (
          <span className="text-muted-foreground">
            {gt`You did not allow it. ${{ name }} was told.`}
          </span>
        ) : ask.status === "gone" ? (
          <span className="text-muted-foreground">
            <T>No longer needed: the work ended first.</T>
          </span>
        ) : actions.canOperate ? (
          <>
            <Button
              size="sm"
              disabled={actions.disabled}
              onClick={(event) =>
                void followAnswer(event.currentTarget, actions.answerAsk(ask.id, true))
              }
            >
              {m(MAESTRO_ALLOW_LABELS[ask.action])}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={actions.disabled}
              onClick={(event) =>
                void followAnswer(event.currentTarget, actions.answerAsk(ask.id, false))
              }
            >
              <T context="answer, does not allow an action">No</T>
            </Button>
          </>
        ) : null}
        {ask.askerThreadId === props.threadId ? null : (
          <Button
            size="sm"
            variant="outline"
            render={
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(scopeThreadRef(environmentId, ask.askerThreadId))}
              />
            }
          >
            <T>Open conversation</T>
          </Button>
        )}
        {isOpen && !actions.connected ? <NotConnected /> : null}
      </div>
    </section>
  );
}

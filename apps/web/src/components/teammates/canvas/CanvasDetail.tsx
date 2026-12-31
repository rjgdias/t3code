import type { CanvasCard, CanvasLine } from "@t3tools/client-runtime/teammate-canvas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isGatekeeper } from "@t3tools/client-runtime/factory";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import { cn } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { useEnvironmentScope } from "../../../state/session";
import { useTeammate } from "../../../state/teammates";
import { textDirection } from "../../../textDirection";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { TeammateRequestCard } from "../../chat/TeammateRequestCard";
import { Button } from "../../ui/button";
import { TeammateFace } from "../TeammateFace";
import { teammatePageParams } from "../TeammateMenu";
import { useModelText } from "../useModelText";
import { useTeammateActions } from "../useTeammateActions";
import { CanvasStateRow } from "./CanvasCard";
import { LINE_LABELS, LINE_LOOKS, useCanvasText } from "./canvasText";

export type CanvasSelection =
  | { readonly kind: "card"; readonly card: CanvasCard }
  | {
      readonly kind: "line";
      readonly line: CanvasLine;
      readonly from: CanvasCard;
      readonly to: CanvasCard;
    };

const Muted = ({ children }: { readonly children: ReactNode }) => (
  <p dir="auto" className="text-xs text-muted-foreground wrap-anywhere">
    {children}
  </p>
);

function OpenThread(props: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) {
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  return (
    <Button
      size="sm"
      render={<Link to="/$environmentId/$threadId" params={buildThreadRouteParams(ref)} />}
    >
      <T>Open conversation</T>
    </Button>
  );
}

function TeammateDetail(props: {
  readonly entry: TeammateEntry;
  readonly card: Extract<CanvasCard, { readonly kind: "teammate" }>;
}) {
  const gt = useGT();
  const { entry, card } = props;
  const actions = useTeammateActions();
  const model = useModelText(entry);
  const count = card.moreSubagents;
  const delivers = isGatekeeper(entry.teammate);
  return (
    <>
      <Muted>{delivers ? <T>Uses no model</T> : model}</Muted>
      {card.projectTitle === null ? null : <Muted>{card.projectTitle}</Muted>}
      <CanvasStateRow state={card.state} />
      <p
        dir={textDirection(entry.teammate.job)}
        className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere"
      >
        {entry.teammate.job}
      </p>
      {count === 0 ? null : (
        <Muted>
          {gt`${plural({ count }, { one: part`${{ count }} more subagent is not drawn.`, other: part`${{ count }} more subagents are not drawn.` })}`}
        </Muted>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void actions.openConversation(entry)}>
          {delivers ? <T>Open deliveries</T> : <T>Open conversation</T>}
        </Button>
        <Button
          size="sm"
          variant="outline"
          render={
            <Link to="/teammates/$environmentId/$teammateId" params={teammatePageParams(entry)} />
          }
        >
          <T>Open page</T>
        </Button>
      </div>
    </>
  );
}

function CardDetail(props: { readonly card: CanvasCard; readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { card, environmentId } = props;
  const entry = useTeammate(card.kind === "teammate" ? card.entryKey : null);
  if (card.kind === "teammate") {
    return entry === null ? (
      <Muted>
        <T>This teammate was removed. Its requests stay in the conversations.</T>
      </Muted>
    ) : (
      <TeammateDetail entry={entry} card={card} />
    );
  }
  if (card.kind === "subagent") {
    return (
      <>
        <Muted>{gt`Subagent of ${{ name: card.callerName }}`}</Muted>
        <CanvasStateRow state={card.state} />
        <div className="flex">
          <OpenThread environmentId={environmentId} threadId={card.threadId} />
        </div>
      </>
    );
  }
  return card.title === null ? (
    <Muted>
      <T>This conversation was deleted or is hidden here.</T>
    </Muted>
  ) : (
    <>
      <Muted>{card.projectTitle ?? <T>Conversation</T>}</Muted>
      <p className="text-sm">
        <T>The request came from here. The final answer comes back to this conversation.</T>
      </p>
      <div className="flex">
        <OpenThread environmentId={environmentId} threadId={card.threadId} />
      </div>
    </>
  );
}

function LineDetail(props: {
  readonly line: CanvasLine;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { line, environmentId } = props;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { icon: Icon, color } = LINE_LOOKS[line.state];
  const count = line.requestIds.length;
  return (
    <>
      <p className={cn("flex items-center gap-1.5 text-xs", color)}>
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {m(LINE_LABELS[line.state])}
        {count > 1 ? (
          <span className="text-muted-foreground">
            ·{" "}
            {gt`${plural({ count }, { one: part`${{ count }} request`, other: part`${{ count }} requests` })}`}
          </span>
        ) : null}
      </p>
      <ul className="space-y-4">
        {line.requestIds.map((id) => {
          const request = props.requests.find((one) => one.id === id);
          return request === undefined ? null : (
            <li key={id} className="list-none space-y-2">
              <p
                dir={textDirection(request.excerpt)}
                className="line-clamp-6 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere"
              >
                {request.excerpt}
              </p>
              <TeammateRequestCard
                environmentId={environmentId}
                request={request}
                canOperate={canOperate}
                cwd={props.cwd}
                outsideConversation
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Beside the drawing where there is room, under it where there is not. */
export function CanvasDetail(props: {
  readonly selection: CanvasSelection;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}) {
  const gt = useGT();
  const { cardName } = useCanvasText();
  const { selection, onClosed } = props;
  const face =
    selection.kind === "card" && selection.card.kind === "teammate" ? selection.card : null;
  const title =
    selection.kind === "card"
      ? cardName(selection.card)
      : `${cardName(selection.from)} → ${cardName(selection.to)}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the focus the browser drops when the panel leaves the page
  useEffect(() => onClosed, [onClosed]);
  return (
    <aside
      {...workspaceAreaProps("canvas-detail", 2, gt`Details`)}
      className="flex max-h-[45%] min-h-[36%] shrink-0 flex-col border-t bg-card text-card-foreground outline-none @min-[60rem]:max-h-none @min-[60rem]:min-h-0 @min-[60rem]:w-[clamp(20rem,32%,23.75rem)] @min-[60rem]:border-t-0 @min-[60rem]:border-s"
    >
      <header className="flex items-center gap-2 px-4 pt-3 pb-1">
        {face === null ? null : <TeammateFace face={face.face} color={face.color} />}
        <h2
          dir={textDirection(title)}
          className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere"
        >
          {title}
        </h2>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Close details`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pt-1 pb-4">
        {selection.kind === "card" ? (
          <CardDetail card={selection.card} environmentId={props.environmentId} />
        ) : (
          <LineDetail
            line={selection.line}
            requests={props.requests}
            environmentId={props.environmentId}
            cwd={props.cwd}
          />
        )}
      </div>
    </aside>
  );
}

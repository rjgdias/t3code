import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  type TeammateRequestState,
  teammateRequestState,
} from "@t3tools/client-runtime/teammate-requests";
import { isThreadWaitingForUser } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isTeammateRequestOpen,
  TEAMMATE_PASS_LIMIT,
  type TeammateRequest,
  type TeammateRequestPerson,
} from "@t3tools/contracts/teammateRequest";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { useNavigate } from "@tanstack/react-router";
import { type M, msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  ClockIcon,
  CloudOffIcon,
  type LucideIcon,
  SquareIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { cn } from "../../lib/utils";
import { readThreadShell, useThreadShell } from "../../state/entities";
import { useEnvironmentConnected } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { TeammateFace } from "../teammates/TeammateFace";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { stackedThreadToast, toastManager } from "../ui/toast";

const STATE_LABELS: Readonly<Record<TeammateRequestState, string>> = {
  sending: msg("Sending"),
  queued: msg("In the queue"),
  working: msg("Working on it"),
  approval: msg("Waiting for your approval"),
  decision: msg("Waiting for your decision"),
  done: msg("Answered"),
  "no-answer": msg("Finished without an answer"),
  failed: msg("Could not finish"),
  stopping: msg("Stopping"),
  stopped: msg("Stopped"),
  reconnecting: msg("Reconnecting"),
};

const STATE_ICONS: Readonly<Record<TeammateRequestState, readonly [LucideIcon, string]>> = {
  sending: [CircleDashedIcon, "text-muted-foreground"],
  queued: [ClockIcon, "text-muted-foreground"],
  working: [ActivityIcon, "text-info-foreground"],
  approval: [CircleAlertIcon, "text-warning-foreground"],
  decision: [CircleAlertIcon, "text-warning-foreground"],
  done: [CheckIcon, "text-success-foreground"],
  "no-answer": [CheckIcon, "text-muted-foreground"],
  failed: [TriangleAlertIcon, "text-destructive-foreground"],
  stopping: [CircleDashedIcon, "text-muted-foreground"],
  stopped: [SquareIcon, "text-muted-foreground"],
  reconnecting: [CloudOffIcon, "text-muted-foreground"],
};

function useTeammateRequestActions(environmentId: EnvironmentId, request: TeammateRequest) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const retry = useAtomCommand(serverEnvironment.retryTeammateRequest, { reportFailure: false });
  const stop = useAtomCommand(serverEnvironment.stopTeammateRequest, { reportFailure: false });
  const decide = useAtomCommand(serverEnvironment.decideTeammateRequest, { reportFailure: false });
  const run = async (action: "retry" | "stop" | "continue" | "end") => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const { id } = request;
    const result = await (action === "retry"
      ? retry({ environmentId, input: { id } })
      : action === "stop"
        ? stop({ environmentId, input: { id } })
        : decide({ environmentId, input: { id, action } }));
    running.current = false;
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not change the request`,
          description: gt`It may have changed already. Check its state and try again.`,
        }),
      );
    }
  };
  return { busy, run };
}

/** The question a paused request asks, with its two answers. */
export function TeammateDecisionPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly request: TeammateRequest;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const { request } = props;
  const { busy, run } = useTeammateRequestActions(props.environmentId, request);
  const { decision } = request;
  if (decision === null) return null;
  const { name } = decision.person;
  if (decision.reason === "approval") {
    return <p className="text-sm">{gt`${{ name }} needs your yes. Answer in the conversation.`}</p>;
  }
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium wrap-anywhere">
        {decision.reason === "limit"
          ? gt`This request was passed on ${{ count: request.maxPasses }} times. Should ${{ name }} go on?`
          : gt`The teammates do not agree. Should ${{ name }} go on?`}
      </p>
      {decision.summary.trim() === "" ? null : (
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-muted-foreground wrap-anywhere">
          {decision.summary}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || props.disabled}
          onClick={() => void run("end")}
        >
          <T>End the request</T>
        </Button>
        <Button size="sm" disabled={busy || props.disabled} onClick={() => void run("continue")}>
          {gt`Continue for ${{ count: TEAMMATE_PASS_LIMIT }} more handoffs`}
        </Button>
      </div>
    </div>
  );
}

/** Paused requests this conversation works on. The thread that made one shows it in its card. */
export function teammateDecisionBannerItems(
  input: {
    readonly requests: ReadonlyArray<TeammateRequest>;
    readonly thread: ScopedThreadRef | null;
    readonly disabled: boolean;
  },
  m: M,
): ReadonlyArray<ComposerBannerStackItem> {
  const { thread } = input;
  if (thread === null) return [];
  return input.requests
    .filter(
      (request) =>
        request.status === "needs-decision" &&
        // Its own card in the conversation asks that.
        request.decision?.reason !== "approval" &&
        request.originThreadId !== thread.threadId &&
        request.runs.some((run) => run.threadId === thread.threadId),
    )
    .map((request) => ({
      id: `teammate-decision:${request.id}`,
      variant: "warning",
      group: "attention",
      icon: <CircleAlertIcon />,
      title: m(STATE_LABELS.decision),
      children: (
        <div className="ps-7 pe-2 pb-2 whitespace-normal">
          <TeammateDecisionPanel
            environmentId={thread.environmentId}
            request={request}
            disabled={input.disabled}
          />
        </div>
      ),
    }));
}

/** One message to teammates and what each of them made of it, in the thread it was sent from. */
export function TeammateRequestGroup(props: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly canOperate: boolean;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { requests } = props;
  const excerpt = requests[0]!.excerpt;
  const names = formatConjunctionList(
    requests.map(({ person }) => person.name),
    locale,
    m,
  );
  return (
    <section aria-label={gt`Request to ${{ names }}`} className="space-y-3 py-1">
      <div className="ms-auto w-fit max-w-[85%] rounded-xl bg-secondary px-3 py-2 text-sm">
        <p className="mb-0.5 text-muted-foreground text-xs">{gt`To ${{ names }}`}</p>
        <p dir={textDirection(excerpt)} className="line-clamp-6 whitespace-pre-wrap wrap-anywhere">
          {excerpt}
        </p>
      </div>
      {requests.map((request) => (
        <TeammateRequestCard key={request.id} {...props} request={request} />
      ))}
    </section>
  );
}

/** Where one request stands, its answer, and what the person can do about it. */
export function TeammateRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly request: TeammateRequest;
  readonly canOperate: boolean;
  readonly cwd: string | undefined;
  /** Set where there is no conversation to write the next message in. */
  readonly outsideConversation?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId, request } = props;
  const { answer, person, passes, maxPasses } = request;
  const lastRun = request.runs.at(-1);
  const current: TeammateRequestPerson = lastRun?.person ?? person;
  const conversationId = answer?.threadId ?? lastRun?.threadId ?? null;
  const conversation: ScopedThreadRef | null =
    conversationId === null ? null : scopeThreadRef(environmentId, conversationId);
  const shell = useThreadShell(conversation);
  const connected = useEnvironmentConnected(environmentId);
  const state = teammateRequestState(request, {
    connected,
    isWaitingForUser: (threadId) => shell?.id === threadId && isThreadWaitingForUser(shell),
  });
  const { busy, run } = useTeammateRequestActions(environmentId, request);
  const [Icon, iconColor] = STATE_ICONS[state];
  const canStop = isTeammateRequestOpen(request) && state !== "decision";
  const openConversation = () => {
    if (conversation === null) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(conversation),
    });
  };
  const attachToNextMessage = () => {
    if (conversation === null || request.originThreadId === null) return;
    const title = readThreadShell(conversation)?.title ?? person.name;
    useComposerDraftStore
      .getState()
      .addThreadContexts(scopeThreadRef(environmentId, request.originThreadId), [
        threadContextRecord(conversation, title),
      ]);
  };
  return (
    <article
      aria-label={person.name}
      className="space-y-2 rounded-xl border border-border bg-card p-3 text-card-foreground"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <TeammateFace face={person.face} color={person.color} />
        <span dir={textDirection(person.name)} className="min-w-0 truncate font-medium text-sm">
          {person.name}
        </span>
        <span role="status" className="flex items-center gap-1 text-muted-foreground text-xs">
          <Icon aria-hidden className={cn("size-3.5 shrink-0", iconColor)} />
          {m(STATE_LABELS[state])}
          {isTeammateRequestOpen(request) && current.teammateId !== person.teammateId ? (
            <span>· {gt`with ${{ name: current.name }}`}</span>
          ) : null}
        </span>
        {passes > 0 ? (
          <span className="text-muted-foreground text-xs">
            {gt`${{ passes }} of ${{ maxPasses }} handoffs`}
          </span>
        ) : null}
      </header>
      {state === "decision" ? (
        <TeammateDecisionPanel
          environmentId={environmentId}
          request={request}
          disabled={!props.canOperate || !connected}
        />
      ) : null}
      {answer !== null && answer.text.trim() !== "" ? (
        <div className="min-w-0 text-sm">
          {answer.person.teammateId === person.teammateId ? null : (
            <p className="mb-1 flex items-center gap-1.5 text-muted-foreground text-xs">
              <TeammateFace
                face={answer.person.face}
                color={answer.person.color}
                className="size-4 rounded-sm"
              />
              {gt`Answer from ${{ name: answer.person.name }}`}
            </p>
          )}
          <ChatMarkdown
            text={answer.text}
            cwd={props.cwd}
            threadRef={scopeThreadRef(environmentId, answer.threadId)}
            headingLevelOffset={3}
          />
          {answer.truncated ? (
            <p className="mt-1 text-muted-foreground text-xs">
              <T>This answer was cut here.</T>
            </p>
          ) : null}
        </div>
      ) : null}
      {state === "failed" && request.error !== null ? (
        <p className="text-destructive-foreground text-sm wrap-anywhere">{request.error}</p>
      ) : null}
      <footer className="flex flex-wrap gap-2">
        {conversation !== null ? (
          <Button size="xs" variant="outline" onClick={openConversation}>
            {answer?.truncated ? <T>See the full answer</T> : <T>Open conversation</T>}
          </Button>
        ) : null}
        {canStop ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !props.canOperate || !connected}
            aria-label={gt`Stop ${{ name: person.name }}`}
            onClick={() => void run("stop")}
          >
            {gt({ context: "verb, stops a teammate's work" })`Stop`}
          </Button>
        ) : null}
        {state === "failed" && request.canRetry ? (
          <Button
            size="xs"
            disabled={busy || !props.canOperate || !connected}
            onClick={() => void run("retry")}
          >
            <T>Try again</T>
          </Button>
        ) : null}
        {state === "done" && !props.outsideConversation ? (
          <Button size="xs" variant="ghost" onClick={attachToNextMessage}>
            <T>Use in the next message</T>
          </Button>
        ) : null}
      </footer>
    </article>
  );
}

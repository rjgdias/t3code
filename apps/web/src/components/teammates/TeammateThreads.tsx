import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveTeammateState,
  type TeammateEntry,
  type TeammateState,
} from "@t3tools/client-runtime/state/teammates";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { useClosedTeamThreads } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadActivityLine } from "../sidebar/SidebarThreadActivityLine";
import { Button } from "../ui/button";
import { TEAMMATE_STATE_LABELS, TeammateStateIcon } from "./TeammateFace";
import { PageSection, PageSectionEmpty } from "./TeammatePageSection";
import { useTeammateActions } from "./useTeammateActions";

const CLOSED_STEP = 20;

const stateOf = (thread: EnvironmentThreadShell): TeammateState =>
  resolveTeammateState([resolveThreadListRowStatus(thread)]);

const openThreadsOf = ({ mainThread, openThreads }: TeammateEntry) => [
  ...(mainThread === null ? [] : [mainThread]),
  ...openThreads,
];

export const waitingThreads = (entry: TeammateEntry) =>
  openThreadsOf(entry).filter((thread) => stateOf(thread) === "waiting");

function ActivityText({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const text = useThreadActivityLine(thread, resolveThreadListRowStatus(thread) === "preparing");
  return <bdi>{text}</bdi>;
}

function ThreadList({
  threads,
  mainThreadId,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly mainThreadId: string;
}) {
  const m = useMessages();
  return (
    <ul className="divide-y overflow-hidden rounded-lg border">
      {threads.map((thread) => {
        const state = stateOf(thread);
        return (
          <li key={thread.id}>
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({
                environmentId: thread.environmentId,
                threadId: thread.id,
              })}
              className="flex min-h-12 items-center gap-3 px-3 py-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span aria-hidden className="flex">
                <TeammateStateIcon state={state} />
              </span>
              <span className="min-w-0 flex-1">
                <span
                  dir={textDirection(thread.title)}
                  className="block truncate text-sm font-medium"
                >
                  {thread.title}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {thread.id === mainThreadId ? (
                    <>
                      <T>Main conversation</T>
                      {" · "}
                    </>
                  ) : null}
                  {state === "working" ? (
                    <ActivityText thread={thread} />
                  ) : (
                    m(TEAMMATE_STATE_LABELS[state])
                  )}
                </span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatRelativeTimeLabel(thread.updatedAt, m)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ChatButton({ entry }: { readonly entry: TeammateEntry }) {
  const actions = useTeammateActions();
  return (
    <Button size="sm" variant="outline" onClick={() => void actions.openConversation(entry)}>
      <MessageSquareIcon />
      <T>Open conversation</T>
    </Button>
  );
}

export function TeammateNow({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const threads = openThreadsOf(entry);
  const groups = [
    { title: gt`Needs you`, states: ["waiting"] },
    { title: gt`In progress`, states: ["working"] },
    { title: gt`Stopped`, states: ["failed", "limited"] },
  ].flatMap(({ title, states }) => {
    const own = threads.filter((thread) => states.includes(stateOf(thread)));
    return own.length === 0 ? [] : [{ title, threads: own }];
  });
  if (groups.length === 0) {
    return (
      <PageSection title={gt({ context: "what a teammate is doing at this moment" })`Now`}>
        <PageSectionEmpty action={<ChatButton entry={entry} />}>
          <T>Nothing running. What it is working on and what it needs from you show here.</T>
        </PageSectionEmpty>
      </PageSection>
    );
  }
  return (
    <div className="space-y-8">
      {groups.map((group) => (
        <PageSection key={group.title} title={group.title} count={group.threads.length}>
          <ThreadList threads={group.threads} mainThreadId={entry.teammate.mainThreadId} />
        </PageSection>
      ))}
    </div>
  );
}

export function TeammateConversations({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const { mainThread, openThreads, teammate } = entry;
  const closed = useClosedTeamThreads(entry.key);
  const [limit, setLimit] = useState(CLOSED_STEP);
  return (
    <div className="space-y-8">
      <PageSection title={gt`Main conversation`}>
        {mainThread === null ? (
          <PageSectionEmpty action={<ChatButton entry={entry} />}>
            <T>
              The conversation that stays, where you ask for things and routines run. Open it to
              start.
            </T>
          </PageSectionEmpty>
        ) : (
          <ThreadList threads={[mainThread]} mainThreadId={teammate.mainThreadId} />
        )}
      </PageSection>
      <PageSection title={gt`Team`} count={openThreads.length}>
        {openThreads.length === 0 ? (
          <PageSectionEmpty action={<ChatButton entry={entry} />}>
            <T>
              Threads the teammate starts for bigger work. Ask for one in the main conversation, or
              add a thread from its menu.
            </T>
          </PageSectionEmpty>
        ) : (
          <ThreadList threads={openThreads} mainThreadId={teammate.mainThreadId} />
        )}
      </PageSection>
      {closed.length === 0 ? null : (
        <PageSection title={gt`No longer open`} count={closed.length}>
          <ThreadList threads={closed.slice(0, limit)} mainThreadId={teammate.mainThreadId} />
          {closed.length > limit ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setLimit((current) => current + CLOSED_STEP)}
            >
              <T>Show more</T>
            </Button>
          ) : null}
        </PageSection>
      )}
    </div>
  );
}

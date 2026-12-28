import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { TeammateEventHistoryEntry } from "@t3tools/contracts/teammateEvents";
import { Link } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  ClockIcon,
  ExternalLinkIcon,
  LayersIcon,
  type LucideIcon,
} from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DialogFooter, DialogPanel } from "../ui/dialog";
import { EVENT_KIND_TEXT, EVENT_REASON_TEXT, EVENT_RESULT_TEXT } from "./teammateEventText";

const RESULT_ICONS: Readonly<Record<TeammateEventHistoryEntry["result"], LucideIcon>> = {
  waiting: ClockIcon,
  started: CircleCheckIcon,
  joined: LayersIcon,
  ignored: CircleMinusIcon,
  failed: CircleAlertIcon,
};

const LINK_CLASS =
  "inline-flex items-center gap-1 rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

export function RoutineEventHistory(props: {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
  readonly onBack: () => void;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const { environmentId } = props;
  const query = useEnvironmentQuery(
    serverEnvironment.teammateEventHistory({ environmentId, input: { taskId: props.taskId } }),
    m,
  );
  const entries = query.data?.entries;
  return (
    <>
      <DialogPanel>
        {query.error !== null ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {query.error}
          </p>
        ) : entries === undefined ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading history…</T>
          </p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No events received yet. The routine will follow new activity on GitHub.</T>
          </p>
        ) : (
          <ul className="m-0 divide-y divide-border p-0">
            {entries.map((entry) => {
              const Icon = RESULT_ICONS[entry.result];
              return (
                <li key={entry.id} className="list-none space-y-1 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <Icon aria-hidden className="size-3.5 shrink-0" />
                      {m(EVENT_RESULT_TEXT[entry.result])}
                    </span>
                    {entry.test ? (
                      <Badge variant="outline">
                        <T context="tag on a run started by the test button">Test</T>
                      </Badge>
                    ) : null}
                    <span className="text-muted-foreground">
                      {m(EVENT_KIND_TEXT[entry.kind])}
                      {" · "}
                      <RelativeTime timestamp={entry.at} />
                    </span>
                  </div>
                  {entry.title !== "" ? (
                    <p className="break-words text-sm" dir={textDirection(entry.title)}>
                      {entry.title}
                    </p>
                  ) : null}
                  {entry.reason !== null ? (
                    <p className="text-muted-foreground">{m(EVENT_REASON_TEXT[entry.reason])}</p>
                  ) : null}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                    {entry.url?.startsWith("https://") ? (
                      <a
                        href={entry.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={LINK_CLASS}
                      >
                        <T>View on GitHub</T>
                        <ExternalLinkIcon aria-hidden className="size-3" />
                      </a>
                    ) : null}
                    {entry.threadId !== null ? (
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams(
                          scopeThreadRef(environmentId, entry.threadId),
                        )}
                        className={LINK_CLASS}
                        onClick={props.onClose}
                      >
                        <T>Open conversation</T>
                      </Link>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" autoFocus onClick={props.onBack}>
          <T>Back</T>
        </Button>
        <Button variant="outline" disabled={query.isPending} onClick={query.refresh}>
          <T>Refresh</T>
        </Button>
      </DialogFooter>
    </>
  );
}

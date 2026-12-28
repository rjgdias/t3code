import { teammateEventTaskState } from "@t3tools/client-runtime/teammate-event-draft";
import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { TeammateEventState } from "@t3tools/contracts/teammateEvents";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CirclePauseIcon,
  ClockIcon,
  type LucideIcon,
  UnplugIcon,
} from "lucide-react";

import { useEnvironmentConnected } from "../../state/environments";
import { useTeammateEvents } from "../../state/teammates";
import { cn } from "../../lib/utils";
import { RelativeTime } from "../RelativeTime";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Button } from "../ui/button";
import { closeOpenTeammateDialog } from "./teammateDialogStore";
import { EVENT_STATE_TEXT } from "./teammateEventText";

const CALM_ICONS: Partial<Record<TeammateEventState | "disconnected", LucideIcon>> = {
  active: CircleCheckIcon,
  "checking-first-time": ClockIcon,
  paused: CirclePauseIcon,
  disconnected: UnplugIcon,
};

function useEventRoutine(environmentId: EnvironmentId, taskId: ScheduledTaskId) {
  const connected = useEnvironmentConnected(environmentId);
  const { list, error } = useTeammateEvents(environmentId);
  return {
    error,
    routine: list?.routines.find((routine) => routine.taskId === taskId),
    state: teammateEventTaskState(taskId, connected, list),
  };
}

/** The state in a word or two, for lists that only have one line. */
export function RoutineEventStateLabel(props: {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
}) {
  const m = useMessages();
  const { state } = useEventRoutine(props.environmentId, props.taskId);
  return state === null ? null : m(EVENT_STATE_TEXT[state].label);
}

/** What the routine is doing, what is wrong and what to do about it. */
export function RoutineEventStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId } = props;
  const { routine, state, error } = useEventRoutine(environmentId, props.taskId);
  if (state === null) {
    return error === null ? null : (
      <p role="alert" className="text-xs text-destructive-foreground">
        {error}
      </p>
    );
  }
  const { label, detail } = EVENT_STATE_TEXT[state];
  const calmIcon = CALM_ICONS[state];
  const Icon = calmIcon ?? CircleAlertIcon;
  const webhookTitle = routine?.status.webhookTitle;
  const until = routine?.status.until;
  const possibleWebhookTitle =
    state === "active" || state === "checking-first-time"
      ? routine?.possibleWebhookTitle
      : undefined;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p
        className={cn(
          "flex items-center gap-1.5",
          calmIcon === undefined ? "text-warning-foreground" : "text-foreground",
        )}
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {/* Only the label is announced: the times next to it change every minute. */}
        <span role="status">{m(label)}</span>
      </p>
      {detail !== undefined ? <p>{m(detail)}</p> : null}
      {state === "rate-limited" && until !== undefined ? (
        <p>
          <T>
            Checks resume <ScheduledRelativeLabel value={until} />.
          </T>
        </p>
      ) : null}
      {webhookTitle !== undefined ? (
        <p>{gt`"${{ webhookTitle }}" already sends these events here. Pause it to use this routine.`}</p>
      ) : null}
      {possibleWebhookTitle !== undefined ? (
        <p>{gt`"${{ webhookTitle: possibleWebhookTitle }}" may send the same events here. Check it to avoid running twice.`}</p>
      ) : null}
      {routine !== undefined ? (
        <p>
          {gt`${{ used: routine.usage.hour }} of ${{ limit: routine.limits.perHour }} in the last hour · ${{ usedToday: routine.usage.day }} of ${{ dailyLimit: routine.limits.perDay }} in the last 24 h`}
        </p>
      ) : null}
      {routine?.lastCheckedAt && (state === "active" || state === "offline") ? (
        <p>
          <T>
            Last checked <RelativeTime timestamp={routine.lastCheckedAt} />
          </T>
        </p>
      ) : null}
      {state === "not-connected" || state === "no-access" ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            closeOpenTeammateDialog();
            void navigate({ to: "/settings/source-control", search: { machine: environmentId } });
          }}
        >
          <T>Open Source Control settings</T>
        </Button>
      ) : null}
    </div>
  );
}

import type { MaestroJobState } from "@t3tools/client-runtime/maestro";
import type { MAESTRO_RULE_ACTIONS, MaestroAction, MaestroJob } from "@t3tools/contracts/maestro";
import { msg } from "gt-react";
import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleSlashIcon,
  ClockIcon,
  type LucideIcon,
  SquareIcon,
  TriangleAlertIcon,
} from "lucide-react";

export const MAESTRO_RULE_LABELS: Readonly<Record<(typeof MAESTRO_RULE_ACTIONS)[number], string>> =
  {
    github: msg("Send to GitHub, open or merge a PR"),
    deploy: msg("Publish or deploy"),
    delete: msg("Delete files, data or branches"),
    spend: msg("Spend money or send someone a message"),
    install: msg("Install a new dependency"),
  };

export const MAESTRO_ALLOW_LABELS: Readonly<Record<MaestroAction, string>> = {
  github: msg("Yes, you can send it"),
  deploy: msg("Yes, you can publish"),
  delete: msg("Yes, you can delete"),
  spend: msg("Yes, go ahead"),
  install: msg("Yes, you can install it"),
  other: msg("Yes, go ahead"),
};

export const MAESTRO_JOB_LOOKS: Readonly<
  Record<
    MaestroJobState,
    { readonly label: string; readonly icon: LucideIcon; readonly color: string }
  >
> = {
  approval: { label: msg("Waiting to start"), icon: ClockIcon, color: "text-muted-foreground" },
  dependency: {
    label: msg("Waiting for another job"),
    icon: ClockIcon,
    color: "text-muted-foreground",
  },
  queued: { label: msg("In the queue"), icon: ClockIcon, color: "text-muted-foreground" },
  working: { label: msg("Working on it"), icon: ActivityIcon, color: "text-info-foreground" },
  "needs-you": {
    label: msg("Waiting for you"),
    icon: CircleAlertIcon,
    color: "text-warning-foreground",
  },
  done: { label: msg("Job done"), icon: CheckIcon, color: "text-success-foreground" },
  failed: {
    label: msg("Could not finish this job"),
    icon: TriangleAlertIcon,
    color: "text-destructive-foreground",
  },
  stopped: { label: msg("Job stopped"), icon: SquareIcon, color: "text-muted-foreground" },
  "not-done": { label: msg("Not done"), icon: CircleSlashIcon, color: "text-muted-foreground" },
};

export const MAESTRO_REASONS: Readonly<Record<NonNullable<MaestroJob["reason"]>, string>> = {
  "teammate-gone": msg("The teammate was deleted."),
  "project-gone": msg("The project was removed."),
  dependency: msg("A job it depended on did not finish."),
  "maestro-gone": msg("The Maestro was deleted before this job started."),
  lost: msg("The request for this job was lost."),
};

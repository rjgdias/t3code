import type { CheckResult, MaestroPairPhase } from "@t3tools/contracts/maestroPair";
import { msg } from "gt-react";
import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";

export interface Look {
  readonly icon: LucideIcon;
  readonly color: string;
}

export const LOOKS = {
  working: { icon: ActivityIcon, color: "text-info-foreground" },
  waiting: { icon: CircleAlertIcon, color: "text-warning-foreground" },
  passed: { icon: CheckIcon, color: "text-success-foreground" },
  failed: { icon: TriangleAlertIcon, color: "text-destructive-foreground" },
  idle: { icon: ClockIcon, color: "text-muted-foreground" },
} satisfies Record<string, Look>;

export const PAIR_PHASES: Readonly<
  Record<MaestroPairPhase, { readonly label: string; readonly look: Look }>
> = {
  preparing: { label: msg("Getting the folders ready"), look: LOOKS.working },
  writing: { label: msg("Two versions are being made"), look: LOOKS.working },
  checking: { label: msg("Running the checks"), look: LOOKS.working },
  reviewing: { label: msg("In blind review"), look: LOOKS.working },
  fixing: { label: msg("The author is correcting it"), look: LOOKS.working },
  chosen: { label: msg("One version was chosen"), look: LOOKS.passed },
  "needs-person": { label: msg("You choose the version"), look: LOOKS.waiting },
  failed: { label: msg("Neither version was finished"), look: LOOKS.failed },
  stopped: { label: msg("Stopped"), look: LOOKS.idle },
};

export const CHECK_OUTCOMES: Readonly<
  Record<CheckResult["outcome"], { readonly label: string; readonly look: Look }>
> = {
  passed: { label: msg("passed"), look: LOOKS.passed },
  failed: { label: msg("failed"), look: LOOKS.failed },
  "timed-out": { label: msg("took too long"), look: LOOKS.failed },
  "not-run": { label: msg("did not run"), look: LOOKS.idle },
};

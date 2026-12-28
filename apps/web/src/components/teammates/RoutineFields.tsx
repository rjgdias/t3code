import { weekdayShortLabel } from "@t3tools/client-runtime/weekday-label";
import { T, useGT, useLocale } from "gt-react";
import { type ReactNode, useId } from "react";

import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { RoutineEventChoice, RoutineEventFields } from "./RoutineEventFields";
import type { RoutineDraft } from "./teammateDraft";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

export function RoutineFields(props: {
  readonly draft: RoutineDraft;
  /** The zone the server reads the time in, once known. */
  readonly timeZone: string | undefined;
  /** False on an older server, which only leaves the advanced webhook. */
  readonly offersEvents: boolean;
  /** An existing routine keeps its kind. */
  readonly editing?: boolean;
  /** What happens when an advanced webhook is chosen. */
  readonly webhookNote: ReactNode;
  readonly onChange: (change: Partial<RoutineDraft>) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const id = useId();
  const { draft, timeZone, offersEvents, editing = false, onChange } = props;
  return (
    // The shared field border is under 3:1 against the dialog.
    <div className="space-y-4 [--contrast-input:color-mix(in_srgb,var(--contrast-foreground)_55%,transparent)] dark:[--contrast-input:color-mix(in_srgb,var(--contrast-foreground)_45%,transparent)]">
      {editing ? null : (
        <div className="space-y-2">
          <p id={`${id}-when`} className="text-sm font-medium">
            <T>When it should work</T>
          </p>
          <RadioGroup
            aria-labelledby={`${id}-when`}
            value={draft.kind === "time" ? "time" : "event"}
            onValueChange={(when) =>
              onChange({ kind: when === "time" ? "time" : offersEvents ? "event" : "webhook" })
            }
          >
            <Label>
              <Radio value="time" />
              <T>At a set time</T>
            </Label>
            <Label>
              <Radio value="event" />
              <T>When something happens</T>
            </Label>
          </RadioGroup>
        </div>
      )}
      {draft.kind === "time" ? null : (
        <RoutineEventChoice
          value={draft.kind === "webhook" ? "webhook" : draft.event.trigger}
          offersEvents={offersEvents}
          offersWebhook={!editing}
          onChange={(choice) =>
            onChange(
              choice === "webhook"
                ? { kind: "webhook" }
                : { kind: "event", event: { ...draft.event, trigger: choice } },
            )
          }
        />
      )}
      {draft.kind === "webhook" ? (
        <p className="text-sm text-muted-foreground">{props.webhookNote}</p>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-title`}>
            <T>Routine name</T>
          </Label>
          <Input
            id={`${id}-title`}
            value={draft.title}
            maxLength={200}
            placeholder={
              draft.kind === "event" ? gt`e.g. Review new pull requests` : gt`e.g. Morning summary`
            }
            onChange={(event) => onChange({ title: event.target.value })}
          />
        </div>
      )}
      {draft.kind === "event" ? (
        <RoutineEventFields
          draft={draft.event}
          onChange={(change) => onChange({ event: { ...draft.event, ...change } })}
        />
      ) : null}
      {draft.kind === "time" ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-prompt`}>
              <T>What to ask each time</T>
            </Label>
            <Textarea
              id={`${id}-prompt`}
              rows={2}
              value={draft.prompt}
              onChange={(event) => onChange({ prompt: event.target.value })}
            />
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-time`}>
                <T>Time</T>
              </Label>
              <Input
                id={`${id}-time`}
                type="time"
                nativeInput
                value={draft.timeOfDay}
                onChange={(event) => onChange({ timeOfDay: event.target.value })}
              />
            </div>
            <ToggleGroup
              multiple
              aria-label={gt`Days`}
              value={draft.weekdays.map(String)}
              onValueChange={(days) => onChange({ weekdays: days.map(Number) })}
            >
              {WEEKDAYS.map((day) => (
                <Toggle key={day} value={String(day)}>
                  {weekdayShortLabel(day, locale)}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
          <p className="text-xs text-muted-foreground">
            {timeZone
              ? gt`The time follows the clock of the machine that runs it (${{ timeZone }}).`
              : gt`The time follows the clock of the machine that runs it.`}{" "}
            <T>
              Each run uses the conversation's provider and model and can count toward your usage
              limits.
            </T>
          </p>
        </>
      ) : null}
    </div>
  );
}

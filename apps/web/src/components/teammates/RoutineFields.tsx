import { weekdayShortLabel } from "@t3tools/client-runtime/weekday-label";
import { T, useGT, useLocale } from "gt-react";
import { useId } from "react";

import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import type { RoutineDraft } from "./teammateDraft";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

export function RoutineFields(props: {
  readonly draft: RoutineDraft;
  /** The zone the server reads the time in, once known. */
  readonly timeZone: string | undefined;
  readonly onChange: (change: Partial<RoutineDraft>) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const id = useId();
  const { draft, timeZone, onChange } = props;
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-title`}>
          <T>Routine name</T>
        </Label>
        <Input
          id={`${id}-title`}
          value={draft.title}
          placeholder={gt`e.g. Morning summary`}
          onChange={(event) => onChange({ title: event.target.value })}
        />
      </div>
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
    </div>
  );
}

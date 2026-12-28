import {
  type TeammateEventDraft,
  teammateEventDraftInstructions,
  teammateEventDraftProblems,
  teammateEventDraftWho,
} from "@t3tools/client-runtime/teammate-event-draft";
import { TEAMMATE_EVENT_TEMPLATES } from "@t3tools/client-runtime/teammate-event-templates";
import {
  MAX_TEAMMATE_EVENT_RUNS_PER_DAY,
  MAX_TEAMMATE_EVENT_RUNS_PER_HOUR,
  TeammateEventCheckScope,
  teammateEventFilterFields,
  TeammateEventTrigger,
  TeammateEventWho,
} from "@t3tools/contracts/teammateEvents";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useRef } from "react";

import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { EVENT_SCOPE_TEXT, EVENT_WHO_TEXT } from "./teammateEventText";

const WEBHOOK_LABEL = msg("Another service, with an advanced webhook");

const PROBLEM_LABELS = {
  empty: msg("Write what the teammate should do."),
  placeholder: msg(
    "This text cannot contain {{ or }}. To place values yourself, use an advanced webhook.",
  ),
  "too-long": msg("This text is too long. Shorten it to save."),
} as const;

// The fields' own error border is under 3:1 until they have the focus.
const ERROR_FRAME =
  "relative w-full after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:border-destructive-foreground has-aria-invalid:after:border";

function Choice<Value extends string>(props: {
  readonly id: string;
  readonly value: Value;
  readonly options: ReadonlyArray<Value>;
  readonly labelOf: (value: Value) => string;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <Select
      value={props.value}
      onValueChange={(next) => {
        const chosen = props.options.find((option) => option === next);
        if (chosen !== undefined) props.onChange(chosen);
      }}
    >
      <SelectTrigger
        size="sm"
        id={props.id}
        // The default arrow is under 3:1 on the light theme.
        icon={<ChevronDownIcon aria-hidden className="-me-1 size-3.5" />}
      >
        <SelectValue>{props.labelOf(props.value)}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {props.options.map((option) => (
          <SelectItem key={option} value={option}>
            {props.labelOf(option)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Which event starts the routine. An advanced webhook is one of the answers, unless editing. */
export function RoutineEventChoice(props: {
  readonly value: TeammateEventTrigger | "webhook";
  readonly offersEvents: boolean;
  readonly offersWebhook: boolean;
  readonly onChange: (value: TeammateEventTrigger | "webhook") => void;
}) {
  const m = useMessages();
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        <T>What starts it</T>
      </Label>
      <Choice
        id={id}
        value={props.value}
        options={[
          ...(props.offersEvents ? TeammateEventTrigger.literals : []),
          ...(props.offersWebhook ? (["webhook"] as const) : []),
        ]}
        labelOf={(value) =>
          m(value === "webhook" ? WEBHOOK_LABEL : TEAMMATE_EVENT_TEMPLATES[value].label)
        }
        onChange={props.onChange}
      />
    </div>
  );
}

function RunLimit(props: {
  readonly id: string;
  readonly label: string;
  readonly value: number | null;
  readonly max: number;
  readonly invalid: boolean;
  readonly hintId: string;
  readonly problemId: string;
  readonly onChange: (value: number | null) => void;
}) {
  const gt = useGT();
  const { label } = props;
  return (
    <NumberField
      id={props.id}
      size="sm"
      min={1}
      max={props.max}
      value={props.value}
      onValueChange={props.onChange}
    >
      <Label htmlFor={props.id}>{label}</Label>
      <div className={ERROR_FRAME}>
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={gt`Decrease: ${{ label }}`} />
          <NumberFieldInput
            aria-invalid={props.invalid || undefined}
            aria-describedby={props.invalid ? `${props.hintId} ${props.problemId}` : props.hintId}
          />
          <NumberFieldIncrement aria-label={gt`Increase: ${{ label }}`} />
        </NumberFieldGroup>
      </div>
    </NumberField>
  );
}

export function RoutineEventFields(props: {
  readonly draft: TeammateEventDraft;
  readonly onChange: (change: Partial<TeammateEventDraft>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { draft, onChange } = props;
  const filters = teammateEventFilterFields(draft.trigger, draft.scope);
  const problems = teammateEventDraftProblems(draft);
  const instructions = teammateEventDraftInstructions(draft, m);
  const instructionsRef = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      {draft.trigger === "checks-failed" ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-scope`}>
            <T>Where CI failed</T>
          </Label>
          <Choice
            id={`${id}-scope`}
            value={draft.scope}
            options={TeammateEventCheckScope.literals}
            labelOf={(scope) => m(EVENT_SCOPE_TEXT[scope])}
            onChange={(scope) => onChange({ scope })}
          />
        </div>
      ) : null}
      {filters.who || filters.branch || filters.label ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {filters.who ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-who`}>
                <T>From whom</T>
              </Label>
              <Choice
                id={`${id}-who`}
                value={teammateEventDraftWho(draft)}
                options={TeammateEventWho.literals}
                labelOf={(who) => m(EVENT_WHO_TEXT[who])}
                onChange={(who) => onChange({ who })}
              />
            </div>
          ) : null}
          {filters.branch ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-branch`}>
                <T>Target branch (optional)</T>
              </Label>
              <Input
                id={`${id}-branch`}
                size="sm"
                value={draft.branch}
                maxLength={255}
                placeholder={gt`Any branch`}
                onChange={(event) => onChange({ branch: event.target.value })}
              />
            </div>
          ) : null}
          {filters.label ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-label`}>
                <T>Label (optional)</T>
              </Label>
              <Input
                id={`${id}-label`}
                size="sm"
                value={draft.label}
                maxLength={255}
                placeholder={gt`Any label`}
                onChange={(event) => onChange({ label: event.target.value })}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="space-y-1.5">
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4">
          <Label htmlFor={`${id}-instructions`}>
            <T>What the teammate should do</T>
          </Label>
          {draft.instructions !== null ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                onChange({ instructions: null });
                // This button goes away, so the focus moves to the text it changed.
                instructionsRef.current?.focus();
              }}
            >
              <T>Restore suggestion</T>
            </Button>
          ) : null}
        </div>
        <div className={ERROR_FRAME}>
          <Textarea
            ref={instructionsRef}
            id={`${id}-instructions`}
            rows={3}
            value={instructions}
            dir={textDirection(instructions)}
            aria-invalid={problems.instructions !== null || undefined}
            aria-describedby={`${id}-instructions-hint${problems.instructions === null ? "" : ` ${id}-instructions-problem`}`}
            onChange={(event) => onChange({ instructions: event.target.value })}
          />
        </div>
        {problems.instructions !== null ? (
          <p
            id={`${id}-instructions-problem`}
            role="alert"
            className="text-xs text-destructive-foreground"
          >
            {m(PROBLEM_LABELS[problems.instructions])}
          </p>
        ) : null}
        <p id={`${id}-instructions-hint`} className="text-xs text-muted-foreground">
          <T>
            The teammate follows the conversation's permissions. What comes from GitHub is treated
            as untrusted data.
          </T>
        </p>
      </div>
      <div className="space-y-1.5">
        <div className="grid gap-4 sm:grid-cols-2">
          <RunLimit
            id={`${id}-hour`}
            label={gt`Runs per hour`}
            value={draft.perHour}
            max={MAX_TEAMMATE_EVENT_RUNS_PER_HOUR}
            invalid={problems.perHour}
            hintId={`${id}-limits`}
            problemId={`${id}-limits-problem`}
            onChange={(perHour) => onChange({ perHour })}
          />
          <RunLimit
            id={`${id}-day`}
            label={gt`Runs in 24 hours`}
            value={draft.perDay}
            max={MAX_TEAMMATE_EVENT_RUNS_PER_DAY}
            invalid={problems.perDay}
            hintId={`${id}-limits`}
            problemId={`${id}-limits-problem`}
            onChange={(perDay) => onChange({ perDay })}
          />
        </div>
        {problems.perHour || problems.perDay ? (
          <p
            id={`${id}-limits-problem`}
            role="alert"
            className="text-xs text-destructive-foreground"
          >
            <T>Fill in both limits to save.</T>
          </p>
        ) : null}
        <p id={`${id}-limits`} className="text-xs text-muted-foreground">
          {gt`Up to ${{ perHour: MAX_TEAMMATE_EVENT_RUNS_PER_HOUR }} per hour and ${{ perDay: MAX_TEAMMATE_EVENT_RUNS_PER_DAY }} in 24 hours. Events on the same pull request or issue join into one run. Each run uses the conversation's model and can count toward your usage limits.`}
        </p>
      </div>
    </>
  );
}

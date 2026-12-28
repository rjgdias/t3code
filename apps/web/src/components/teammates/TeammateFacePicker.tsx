import { T, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { TeammateFace } from "./TeammateFace";
import {
  TEAMMATE_COLOR_IDS,
  TEAMMATE_COLORS,
  TEAMMATE_FACE_IDS,
  TEAMMATE_FACE_LABELS,
} from "./teammateFaces";

// Native radios, so arrow keys, one tab stop and form semantics come with the browser.
function Choice(props: {
  readonly name: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <label className="relative flex cursor-pointer items-center justify-center rounded-lg border border-border p-1 hover:bg-accent has-checked:border-foreground has-checked:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset has-disabled:cursor-not-allowed has-disabled:opacity-64 forced-colors:has-checked:outline-2">
      <input
        type="radio"
        className="absolute inset-0 cursor-pointer opacity-0"
        name={props.name}
        checked={props.checked}
        aria-label={props.label}
        onChange={props.onSelect}
      />
      {props.children}
      {props.checked ? (
        <span
          aria-hidden
          className="pointer-events-none absolute -end-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full bg-foreground text-background"
        >
          <CheckIcon className="size-3" strokeWidth={3} />
        </span>
      ) : null}
    </label>
  );
}

export function TeammateFacePicker(props: {
  readonly face: string;
  readonly color: string;
  readonly onChange: (look: { readonly face?: string; readonly color?: string }) => void;
}) {
  const m = useMessages();
  return (
    <div className="space-y-3">
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-medium">
          <T>Face</T>
        </legend>
        <div className="flex flex-wrap gap-2">
          {TEAMMATE_FACE_IDS.map((face) => (
            <Choice
              key={face}
              name="teammate-face"
              label={m(TEAMMATE_FACE_LABELS[face])}
              checked={props.face === face}
              onSelect={() => props.onChange({ face })}
            >
              <TeammateFace face={face} color={props.color} className="size-10" />
            </Choice>
          ))}
        </div>
      </fieldset>
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-medium">
          <T>Color</T>
        </legend>
        <div className="flex flex-wrap gap-2">
          {TEAMMATE_COLOR_IDS.map((color) => (
            <Choice
              key={color}
              name="teammate-color"
              label={m(TEAMMATE_COLORS[color].label)}
              checked={props.color === color}
              onSelect={() => props.onChange({ color })}
            >
              <span
                aria-hidden
                className="size-6 rounded-md"
                style={{ backgroundColor: TEAMMATE_COLORS[color].value }}
              />
            </Choice>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

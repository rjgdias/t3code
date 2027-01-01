import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  GATEKEEPER_CHECK_NAME_MAX_LENGTH,
  GATEKEEPER_MAX_CHECKS,
  GATEKEEPER_MAX_MINUTES,
  type GatekeeperCheck,
  type GatekeeperConfig,
  type GatekeeperSuggestion,
} from "@t3tools/contracts/gatekeeper";
import { part, plural, T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useFactoryActions, useFactoryState, useProjectQueues } from "../../state/factory";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { NotConnected } from "./NotConnected";

const DEFAULT_MINUTES = 10;

/** The branch that is guarded, and the commands that check what goes into it. */
export function GatekeeperDialog(props: {
  readonly project: ScopedProjectRef;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId } = props.project;
  const factory = useFactoryState(environmentId);
  const suggestion = useEnvironmentQuery(
    serverEnvironment.gatekeeperSuggestion({ environmentId, input: { projectId } }),
  );
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-h-[85dvh] max-w-[640px]">
        <DialogHeader>
          <DialogTitle>
            <T>Set up delivery</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The Gatekeeper joins finished work, runs your commands on it and asks for your yes.
              Nothing enters the branch without it.
            </T>
          </DialogDescription>
        </DialogHeader>
        {factory === null || suggestion.data === null ? (
          <>
            <DialogPanel>
              {suggestion.error === null ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Loading…</T>
                </p>
              ) : (
                <div className="space-y-2">
                  <p role="alert" className="text-sm text-destructive-foreground">
                    <T>Could not read the project.</T>
                  </p>
                  <Button size="sm" variant="outline" onClick={suggestion.refresh}>
                    <T>Try again</T>
                  </Button>
                </div>
              )}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={props.onClose}>
                <T context="button, closes the dialog">Close</T>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <GatekeeperForm
            {...props}
            suggestion={suggestion.data}
            config={factory.configs.find((config) => config.projectId === projectId) ?? null}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

interface Row extends GatekeeperCheck {
  readonly key: number;
}

function GatekeeperForm(props: {
  readonly project: ScopedProjectRef;
  readonly suggestion: GatekeeperSuggestion;
  readonly config: GatekeeperConfig | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const { suggestion, config } = props;
  const { environmentId, projectId } = props.project;
  const actions = useFactoryActions(environmentId);
  const queue = useProjectQueues(environmentId).find((one) => one.projectId === projectId);
  const [branch, setBranch] = useState(config?.branch ?? suggestion.branch ?? "");
  const [prepare, setPrepare] = useState<GatekeeperCheck>(
    config?.prepare ?? { command: "", minutes: DEFAULT_MINUTES },
  );
  const [rows, setRows] = useState<ReadonlyArray<Row>>(
    () => config?.checks.map((check, key) => ({ ...check, key })) ?? [],
  );
  const [nextKey, setNextKey] = useState(rows.length);
  const [confirmed, setConfirmed] = useState(config?.enabled === true);
  const isOn = config?.enabled === true;
  const waiting = queue?.changes.length ?? 0;
  const checks = rows.flatMap(({ command, minutes, name }) =>
    command.trim() === ""
      ? []
      : [
          {
            command: command.trim(),
            minutes,
            ...(name?.trim() ? { name: name.trim() } : {}),
          },
        ],
  );
  const suggestions = suggestion.checks.filter(
    (command) => !checks.some((check) => check.command === command),
  );
  const isFull = rows.length >= GATEKEEPER_MAX_CHECKS;

  const add = (command: string) => {
    setConfirmed(false);
    setRows((current) => [
      ...current.filter((row) => row.command.trim() !== ""),
      { key: nextKey, command, minutes: DEFAULT_MINUTES },
    ]);
    setNextKey(nextKey + 1);
  };
  const change = (key: number, next: Partial<GatekeeperCheck>) => {
    // A name changes nothing of what runs.
    if (next.command !== undefined || next.minutes !== undefined) setConfirmed(false);
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...next } : row)));
  };
  const save = async (enabled: boolean) => {
    const saved = await actions.configureGatekeeper({
      projectId,
      enabled,
      ...(enabled
        ? {
            branch: branch.trim(),
            prepare:
              prepare.command.trim() === ""
                ? null
                : { command: prepare.command.trim(), minutes: prepare.minutes },
            checks,
            confirmed,
          }
        : {
            branch: config!.branch,
            prepare: config!.prepare,
            checks: config!.checks,
            confirmed: false,
          }),
    });
    if (saved) props.onClose();
  };

  if (!suggestion.isGit) {
    return (
      <>
        <DialogPanel>
          <p className="text-sm">
            <T>
              This project cannot use the Gatekeeper. It needs a git repository with at least one
              commit, without submodules and without Git LFS.
            </T>
          </p>
        </DialogPanel>
        <DialogFooter>
          {isOn && actions.canOperate ? (
            <Button variant="outline" disabled={actions.disabled} onClick={() => void save(false)}>
              <T>Turn off the Gatekeeper</T>
            </Button>
          ) : null}
          <Button onClick={props.onClose}>
            <T context="button, closes the dialog">Close</T>
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save(true);
      }}
    >
      <DialogPanel>
        <fieldset disabled={!actions.canOperate} className="min-w-0 space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-branch`}>
              <T>Main branch</T>
            </Label>
            <Input
              id={`${id}-branch`}
              dir="ltr"
              list={`${id}-branches`}
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
            />
            <datalist id={`${id}-branches`}>
              {suggestion.branches.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">
              <T>Checks</T>
            </legend>
            <p className="text-xs text-muted-foreground">
              <T>They run in this order, in a folder of their own. Each needs to end well.</T>
            </p>
            {rows.length === 0 ? (
              <p className="text-xs text-warning-foreground">
                <T>Without a check, only merge conflicts are found.</T>
              </p>
            ) : null}
            {rows.map((row, index) => (
              <CommandRow
                key={row.key}
                label={gt`Check ${{ index: index + 1 }}`}
                value={row}
                isNamed
                onChange={(next) => change(row.key, next)}
                onRemove={() => {
                  setConfirmed(false);
                  setRows((current) => current.filter(({ key }) => key !== row.key));
                }}
              />
            ))}
            <div className="flex flex-wrap gap-1.5">
              {isFull
                ? null
                : suggestions.map((command) => (
                    <Button
                      key={command}
                      size="xs"
                      variant="outline"
                      aria-label={gt`Add ${{ command }}`}
                      onClick={() => add(command)}
                    >
                      <PlusIcon />
                      <span dir="ltr" className="font-mono">
                        {command}
                      </span>
                    </Button>
                  ))}
              <Button size="xs" variant="ghost-muted" disabled={isFull} onClick={() => add("")}>
                <PlusIcon />
                <T>Another command</T>
              </Button>
            </div>
          </fieldset>

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">
              <T>Preparation (optional)</T>
            </legend>
            <p className="text-xs text-muted-foreground">
              <T>Runs before the checks, to install what is missing.</T>
            </p>
            <CommandRow
              label={gt`Preparation`}
              value={prepare}
              onChange={(next) => {
                setConfirmed(false);
                setPrepare((current) => ({ ...current, ...next }));
              }}
            />
            {suggestion.prepare !== null && prepare.command.trim() === "" ? (
              <Button
                size="xs"
                variant="outline"
                aria-label={gt`Add ${{ command: suggestion.prepare }}`}
                onClick={() => {
                  setConfirmed(false);
                  setPrepare((current) => ({ ...current, command: suggestion.prepare! }));
                }}
              >
                <PlusIcon />
                <span dir="ltr" className="font-mono">
                  {suggestion.prepare}
                </span>
              </Button>
            ) : null}
          </fieldset>

          <label className="flex items-start gap-2.5 rounded-lg border p-3 text-sm">
            <Checkbox checked={confirmed} onCheckedChange={(next) => setConfirmed(next === true)} />
            <span>
              <T>I read these commands. They run on this computer, with code the agents wrote.</T>
            </span>
          </label>
          {isOn && waiting > 0 ? (
            <p className="text-xs text-muted-foreground">
              {gt`${plural(
                { count: waiting },
                {
                  one: part`If you turn it off, ${{ count: waiting }} change stops in the queue. Nothing is deleted.`,
                  other: part`If you turn it off, ${{ count: waiting }} changes stop in the queue. Nothing is deleted.`,
                },
              )}`}
            </p>
          ) : null}
        </fieldset>
      </DialogPanel>
      <DialogFooter className="sm:items-center">
        <span className="me-auto">{actions.connected ? null : <NotConnected />}</span>
        {isOn && actions.canOperate ? (
          <Button variant="outline" disabled={actions.disabled} onClick={() => void save(false)}>
            <T>Turn off the Gatekeeper</T>
          </Button>
        ) : null}
        <Button variant="outline" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        {actions.canOperate ? (
          <Button type="submit" disabled={actions.disabled || !confirmed || branch.trim() === ""}>
            {isOn ? <T>Save</T> : <T>Turn on the Gatekeeper</T>}
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

function CommandRow(props: {
  readonly label: string;
  readonly value: GatekeeperCheck;
  /** It can have a name that the board shows in place of the command. */
  readonly isNamed?: boolean;
  readonly onChange: (next: Partial<GatekeeperCheck>) => void;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  const { label, value } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.isNamed ? (
        <div className="w-full sm:w-36">
          <Input
            dir="auto"
            size="sm"
            aria-label={gt`Name of ${{ label }}, optional`}
            placeholder={gt`Name (optional)`}
            maxLength={GATEKEEPER_CHECK_NAME_MAX_LENGTH}
            value={value.name ?? ""}
            onChange={(event) => props.onChange({ name: event.target.value })}
          />
        </div>
      ) : null}
      <div className="min-w-0 flex-1">
        <Input
          dir="ltr"
          size="sm"
          aria-label={label}
          spellCheck={false}
          maxLength={500}
          value={value.command}
          onChange={(event) => props.onChange({ command: event.target.value })}
        />
      </div>
      <div className="flex w-28 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        <NumberField
          size="sm"
          min={1}
          max={GATEKEEPER_MAX_MINUTES}
          value={value.minutes}
          onValueChange={(minutes) => {
            if (minutes !== null) props.onChange({ minutes: Math.round(minutes) });
          }}
        >
          <NumberFieldGroup>
            <NumberFieldInput aria-label={gt`Time limit of ${{ label }}, in minutes`} />
          </NumberFieldGroup>
        </NumberField>
        <T context="minutes, short, after a number field">min</T>
      </div>
      {props.onRemove === undefined ? null : (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Remove ${{ label }}`}
          onClick={props.onRemove}
        >
          <XIcon />
        </Button>
      )}
    </div>
  );
}

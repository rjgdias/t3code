import { CODE_TEAM_ROLES } from "@t3tools/client-runtime/code-team";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  RULE_TRIAL_MAX_TASKS,
  RULE_TRIAL_RULE_MAX_LENGTH,
  RULE_TRIAL_RUNS_PER_TASK,
  RULE_TRIAL_TASK_MAX_LENGTH,
  type RuleTrial,
  RuleTrialId,
  type RuleTrialOptionsResult,
  type RuleTrialRule,
} from "@t3tools/contracts/ruleTrial";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { randomUUID } from "../../lib/utils";
import { useFactoryActions } from "../../state/factory";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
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
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { NotConnected } from "./NotConnected";
import { openTeammateDialog } from "./teammateDialogStore";
import { TeammateFace } from "./TeammateFace";
import { useModelText } from "./useModelText";

export interface RuleTrialDraft {
  readonly id: RuleTrialId;
  readonly origin: RuleTrialRule["origin"];
  readonly text: string;
  readonly active: string | null;
  readonly suggestionId: string | null;
  readonly delivered: ReadonlyArray<string>;
  readonly written: ReadonlyArray<{ readonly key: number; readonly text: string }>;
}

/** What is already known when it opens: a suggested trial, a suggestion, or an earlier draft. */
export type RuleTrialStart =
  | { readonly trial: Pick<RuleTrial, "id" | "origin" | "rule" | "suggestionId"> }
  | { readonly suggestionId: string }
  | { readonly draft: RuleTrialDraft };

const draftOf = (start: RuleTrialStart | undefined): RuleTrialDraft => {
  if (start !== undefined && "draft" in start) return start.draft;
  const trial = start !== undefined && "trial" in start ? start.trial : null;
  const suggestionId =
    trial?.suggestionId ??
    (start !== undefined && "suggestionId" in start ? start.suggestionId : null);
  return {
    id: trial?.id ?? RuleTrialId.make(randomUUID()),
    origin: suggestionId === null ? "new" : "suggestion",
    text: trial?.rule ?? "",
    active: null,
    suggestionId,
    delivered: [],
    written: [],
  };
};

const ruleOf = (draft: RuleTrialDraft): RuleTrialRule | null => {
  switch (draft.origin) {
    case "new":
      return draft.text.trim() === "" ? null : { origin: "new", text: draft.text.trim() };
    case "active":
      return draft.active === null ? null : { origin: "active", text: draft.active };
    case "suggestion":
      return { origin: "suggestion", suggestionId: draft.suggestionId! };
  }
};

/** What a blind trial of a rule would take, before the person starts it. */
export function RuleTrialDialog(props: {
  readonly project: ScopedProjectRef;
  readonly start: RuleTrialStart | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, projectId } = props.project;
  const [draft, setDraft] = useState(() => draftOf(props.start));
  // A new rule is looked at once the field is left, not with each letter.
  const [looked, setLooked] = useState(() => ruleOf(draft));
  const base = useEnvironmentQuery(
    serverEnvironment.ruleTrialOptions({ environmentId, input: { projectId, rule: null } }),
  );
  const own = useEnvironmentQuery(
    looked === null
      ? null
      : serverEnvironment.ruleTrialOptions({ environmentId, input: { projectId, rule: looked } }),
  );
  const change = (next: Partial<RuleTrialDraft>) => {
    const changed = { ...draft, ...next };
    setDraft(changed);
    if (changed.origin !== "new" || next.origin !== undefined) setLooked(ruleOf(changed));
  };
  const close = async () => {
    const hasText =
      (draft.origin === "new" && draft.text.trim() !== "" && props.start === undefined) ||
      draft.written.some(({ text }) => text.trim() !== "");
    const isSure =
      !hasText ||
      (await (requestConfirmDialog(gt`Close without starting? What you wrote is lost.`, {
        variant: "destructive",
      }) ?? Promise.resolve(true)));
    if (isSure) props.onClose();
  };
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <DialogPopup className="max-h-[85dvh] max-w-[640px]">
        <DialogHeader>
          <DialogTitle>
            <T>Try a rule</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The same tasks are done with and without the rule, and two reviewers compare them
              without knowing that a rule is being tried. Nothing of it enters your project.
            </T>
          </DialogDescription>
        </DialogHeader>
        {base.data === null ? (
          <>
            <DialogPanel>
              {base.error === null ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Loading…</T>
                </p>
              ) : (
                <div className="space-y-2">
                  <p role="alert" className="text-sm text-destructive-foreground">
                    <T>Could not read the project.</T>
                  </p>
                  <Button size="sm" variant="outline" onClick={base.refresh}>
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
          <RuleTrialForm
            project={props.project}
            draft={draft}
            onChange={change}
            onLook={() => setLooked(ruleOf(draft))}
            options={base.data}
            own={own.data}
            isSuggested={props.start !== undefined && "trial" in props.start}
            onStarted={props.onClose}
            onCancel={() => void close()}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function RuleTrialForm(props: {
  readonly project: ScopedProjectRef;
  readonly draft: RuleTrialDraft;
  readonly onChange: (next: Partial<RuleTrialDraft>) => void;
  readonly onLook: () => void;
  readonly options: RuleTrialOptionsResult;
  /** The same for the rule that was chosen. Null while it loads, and without one. */
  readonly own: RuleTrialOptionsResult | null;
  readonly isSuggested: boolean;
  readonly onStarted: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const id = useId();
  const { draft, options, own, onChange } = props;
  const { environmentId, projectId } = props.project;
  const actions = useFactoryActions(environmentId);
  const blockedText = useBlockedText();
  const [nextKey, setNextKey] = useState(draft.written.length);
  const rule = ruleOf(draft);
  const delivered = draft.delivered.filter((one) => options.tasks.some((task) => task.id === one));
  const written = draft.written.filter(({ text }) => text.trim() !== "");
  const count = delivered.length + written.length;
  const isFull = delivered.length + draft.written.length >= RULE_TRIAL_MAX_TASKS;
  const quoted = draft.origin === "suggestion" ? (own?.rule?.text ?? draft.text) : null;
  const ruleText = (rule?.origin === "new" || rule?.origin === "active" ? rule.text : quoted) ?? "";
  const isRepeated =
    ruleText !== "" &&
    written.some(({ text }) => text.toLowerCase().includes(ruleText.toLowerCase()));
  const blocked = options.blocked ?? own?.blocked ?? null;
  const missing = options.missingRoles;
  const canStart =
    rule !== null &&
    count > 0 &&
    missing.length === 0 &&
    blocked === null &&
    !isRepeated &&
    !actions.disabled;
  const start = async () => {
    if (rule === null || !canStart) return;
    const started = await actions.actOnTrial({
      action: "start",
      id: draft.id,
      projectId,
      rule,
      tasks: [
        ...delivered.map((task) => ({ source: "delivered" as const, id: task })),
        ...written.map(({ text }) => ({ source: "written" as const, text: text.trim() })),
      ],
    });
    if (started) props.onStarted();
    else props.onLook();
  };
  const addTask = () => {
    onChange({ written: [...draft.written, { key: nextKey, text: "" }] });
    setNextKey(nextKey + 1);
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <DialogPanel>
        <fieldset disabled={!actions.canOperate} className="min-w-0 space-y-5">
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">
              <T>Rule</T>
            </legend>
            {draft.origin === "suggestion" ? (
              <>
                {quoted ? (
                  <p dir={textDirection(quoted)} className="text-sm wrap-anywhere">
                    “{quoted}”
                  </p>
                ) : null}
                {own?.rule?.several === true ? (
                  <p className="text-xs text-muted-foreground">
                    <T>The suggestion changes more than one rule, and the trial is of all of it.</T>
                  </p>
                ) : null}
              </>
            ) : (
              <>
                {options.rules.length === 0 || props.isSuggested ? null : (
                  <RadioGroup
                    aria-label={gt`Which rule`}
                    className="flex-row flex-wrap"
                    value={draft.origin}
                    onValueChange={(origin) =>
                      onChange({
                        origin: origin === "active" ? "active" : "new",
                        active: draft.active ?? options.rules[0]!,
                      })
                    }
                  >
                    <label className="flex items-center gap-2 text-sm">
                      <Radio value="new" />
                      <T context="a rule that does not exist yet">A new one</T>
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <Radio value="active" />
                      <T context="a rule">One that already holds</T>
                    </label>
                  </RadioGroup>
                )}
                {draft.origin === "new" ? (
                  <Textarea
                    aria-label={gt`The new rule`}
                    rows={2}
                    autoFocus={draft.text === ""}
                    maxLength={RULE_TRIAL_RULE_MAX_LENGTH}
                    placeholder={gt`e.g. Say what failed before saying what worked`}
                    value={draft.text}
                    onChange={(event) => onChange({ text: event.target.value })}
                    onBlur={props.onLook}
                  />
                ) : (
                  <RadioGroup
                    aria-label={gt`The rule that already holds`}
                    className="max-h-48 overflow-y-auto"
                    value={draft.active}
                    onValueChange={(active) => onChange({ active: String(active) })}
                  >
                    {options.rules.map((text) => (
                      <label key={text} className="flex items-start gap-2 text-sm">
                        <Radio value={text} />
                        <span dir={textDirection(text)} className="min-w-0 wrap-anywhere">
                          {text}
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                )}
              </>
            )}
          </fieldset>

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">
              <T>Tasks</T>{" "}
              <span className="font-normal text-muted-foreground tabular-nums">
                {gt`${{ count }} of ${{ total: RULE_TRIAL_MAX_TASKS }}`}
              </span>
            </legend>
            <p className="text-xs text-muted-foreground">
              {options.tasks.length === 0 ? (
                <T>No finished work can be done again yet. Write a task for the trial.</T>
              ) : (
                <T>Finished work is done again from the point where it started.</T>
              )}
            </p>
            {options.tasks.length === 0 ? null : (
              <ul className="max-h-48 space-y-2 overflow-y-auto">
                {options.tasks.map((task) => {
                  const isChosen = delivered.includes(task.id);
                  return (
                    <li key={task.id}>
                      <label className="flex items-start gap-2.5 text-sm">
                        <Checkbox
                          checked={isChosen}
                          disabled={!isChosen && isFull}
                          onCheckedChange={(next) =>
                            onChange({
                              delivered:
                                next === true
                                  ? [...delivered, task.id]
                                  : delivered.filter((one) => one !== task.id),
                            })
                          }
                        />
                        <span dir={textDirection(task.title)} className="min-w-0 wrap-anywhere">
                          {task.title}
                        </span>
                        <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                          {formatRelativeTimeLabel(task.deliveredAt, m)}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {draft.written.map(({ key, text }, index) => (
              <div key={key} className="flex items-start gap-2">
                <Textarea
                  aria-label={gt`Task ${{ number: index + 1 }} you write`}
                  rows={2}
                  autoFocus={text === ""}
                  maxLength={RULE_TRIAL_TASK_MAX_LENGTH}
                  placeholder={gt`What has to be done, as you would ask a teammate`}
                  value={text}
                  onChange={(event) =>
                    onChange({
                      written: draft.written.map((one) =>
                        one.key === key ? { key, text: event.target.value } : one,
                      ),
                    })
                  }
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Remove the task ${{ number: index + 1 }}`}
                  onClick={() =>
                    onChange({ written: draft.written.filter((one) => one.key !== key) })
                  }
                >
                  <XIcon />
                </Button>
              </div>
            ))}
            <Button size="xs" variant="ghost-muted" disabled={isFull} onClick={addTask}>
              <PlusIcon />
              <T>Write a task</T>
            </Button>
            {count === 1 ? (
              <p className="text-xs text-muted-foreground">
                <T>With one task, the result says little.</T>
              </p>
            ) : null}
          </fieldset>

          <section aria-labelledby={`${id}-people`} className="space-y-2">
            <h3 id={`${id}-people`} className="text-sm font-medium">
              <T>Who takes part</T>
            </h3>
            {missing.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="wrap-anywhere">
                  {gt`The team still needs: ${{
                    names: formatConjunctionList(
                      CODE_TEAM_ROLES.flatMap(({ role, name }) =>
                        missing.includes(role) ? [m(name)] : [],
                      ),
                      locale,
                      m,
                    ),
                  }}`}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    openTeammateDialog({
                      kind: "team",
                      project: props.project,
                      include: missing,
                      returnTo: {
                        kind: "rule-trial",
                        project: props.project,
                        start: { draft },
                      },
                    })
                  }
                >
                  <T>Add to the team</T>
                </Button>
              </div>
            ) : (
              <ul>
                {options.writer === null ? null : (
                  <Participant
                    project={props.project}
                    one={options.writer}
                    role={gt`does each task twice`}
                  />
                )}
                {options.reviewers.map((one) => (
                  <Participant
                    key={one.person.teammateId}
                    project={props.project}
                    one={one}
                    role={gt`reviews blind`}
                  />
                ))}
              </ul>
            )}
          </section>

          {blocked === null && !isRepeated ? null : (
            <Warning>
              {isRepeated
                ? gt`A task already says the rule, so both versions would read it. Write the task without it.`
                : blockedText(blocked!)}
            </Warning>
          )}
          {(own ?? options).warnings.includes("full-access") ? (
            <Warning>
              <T>
                Who does it has full access to the computer and could open the note by itself. If
                that happens, the two versions are not that different.
              </T>
            </Warning>
          ) : null}
          <p aria-live="polite" className="text-sm">
            {count === 0
              ? gt`Choose at least one task`
              : gt`${plural({ count }, { one: part`${{ count }} task, ${{ runs: count * RULE_TRIAL_RUNS_PER_TASK }} runs on your plan: two versions and two reviews`, other: part`${{ count }} tasks, ${{ runs: count * RULE_TRIAL_RUNS_PER_TASK }} runs on your plan: two versions and two reviews each` })}`}
          </p>
        </fieldset>
      </DialogPanel>
      <DialogFooter className="sm:items-center">
        <span className="me-auto">{actions.connected ? null : <NotConnected />}</span>
        <Button variant="outline" onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        {actions.canOperate ? (
          <Button type="submit" disabled={!canStart}>
            <T>Start the trial</T>
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

const Warning = ({ children }: { readonly children: ReactNode }) => (
  <p role="status" className="flex gap-2 text-xs text-warning-foreground">
    <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </p>
);

function useBlockedText() {
  const gt = useGT();
  return ({ reason, detail }: NonNullable<RuleTrialOptionsResult["blocked"]>): string => {
    switch (reason) {
      case "no-git":
        return gt`This needs a git repository with at least one commit, without submodules and without Git LFS.`;
      case "notes":
        return gt`The rules of this project cannot be read now.`;
      case "too-long":
        return gt`With this rule the notes get too long to be given whole. Shorten them first.`;
      case "repeated":
        return detail === null
          ? gt`The version without the rule would read it anyway, so there is nothing to compare.`
          : gt`The version without the rule would read it in ${{ place: detail }} anyway, so there is nothing to compare.`;
      case "rule-gone":
        return gt`This rule changed in the meantime. Look at the note again.`;
      case "busy":
        return gt`Another rule is being tried. Wait for it or stop it.`;
    }
  };
}

function Participant(props: {
  readonly project: ScopedProjectRef;
  readonly one: NonNullable<RuleTrialOptionsResult["writer"]>;
  readonly role: string;
}) {
  const { person } = props.one;
  const entry = useTeammates().find(
    ({ environmentId, teammate }) =>
      environmentId === props.project.environmentId && teammate.id === person.teammateId,
  );
  return (
    <li className="flex min-h-9 items-center gap-2.25 text-sm">
      <TeammateFace face={person.face} color={person.color} className="size-5.5" />
      <span className="min-w-0 flex-1">
        <bdi className="font-medium">{person.name}</bdi>{" "}
        <span className="text-muted-foreground">{props.role}</span>
      </span>
      <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
        {entry === undefined ? props.one.modelSelection.model : <ModelText entry={entry} />}
      </span>
    </li>
  );
}

const ModelText = ({ entry }: { readonly entry: Parameters<typeof useModelText>[0] }) =>
  useModelText(entry);
